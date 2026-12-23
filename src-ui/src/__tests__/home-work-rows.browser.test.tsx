import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// Home's Recent work list as the page mounts it: the real lane partition and
// work facts over four Tasks one automation rule started (each its own Task,
// named alike), a chat whose status takes two lines, a working chat whose
// title takes two lines and an idle chat. The fixture answers no API read, so
// every chat settles on its "Last known:" status, the longest a row shows.
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {ConnectionsProvider} from '@kontourai/station-connect';
import {HomeRecentWorkSection} from './src-ui/src/components/home/HomeRecentWorkSection';
import './src-ui/src/views/HomeView.css';
import {partitionHomeWorkItems, withStableIds} from './src-ui/src/views/home/home-lane-model';
import {buildHomeWorkItems} from './src-ui/src/views/home/home-view-model';
import {homeTaskStatus} from './src-ui/src/views/home/home-task-status';
import {buildWorkFacts} from './src-ui/src/views/home/work-facts';
const NOW = Date.now();
const DAY = 24 * 60 * 60_000;
// Local wall-clock times three weeks back: the first three Tasks last changed
// on the day they were created, the fourth a day later.
const at = (days, hour, minute) => {
  const date = new Date(NOW - 21 * DAY + days * DAY);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
};
const tasks = [[2, 47], [9, 14], [11, 2], [13, 47]].map(([hour, minute], index) => ({
  id: 'task-' + index, projectId: 'station', title: 'Automation: Main qualification red',
  description: '', priority: 'medium', status: 'review', agentId: 'main-repair',
  createdBy: 'automation-rule', createdAt: at(0, hour, minute),
  updatedAt: at(index === 3 ? 1 : 0, 18, 0), workChatConversationIds: ['chat-' + index],
}));
const chat = (id, title, lifecycleLabel, minutesAgo, extra = {}) => ({
  id, conversationId: id, chatSessionId: id, kind: 'chat', kindLabel: 'Direct chat', title,
  projectSlug: 'station', projectLabel: 'Station', agentSlug: 'opencode', agentLabel: 'OpenCode',
  provider: 'opencode', modelLabel: 'GLM', updatedAt: NOW - minutesAgo * 60_000, lifecycleLabel, ...extra,
});
const chatItems = [
  ...tasks.map((task, index) => chat('chat-' + index, 'Repair main', 'Ready', 30_000 + index)),
  chat('queued', 'Clear up space that can be cleaned safely', 'Needs attention', 1440),
  chat('working', 'Can you help me clean up my station chat inbox.. any outstanding work can be resumed, everything else gets settled or marked done', 'Running', 8),
  chat('idle', 'Plan the next release', 'Ready', 95),
];
const items = buildHomeWorkItems({chats: {}, sessions: [], tasks, taskStatus: homeTaskStatus, agents: [], chatItems, retainTaskChildren: true});
const workFacts = buildWorkFacts({items, tasks});
workFacts.set('queued', {...workFacts.get('queued'), attention: 'queued'});
workFacts.set('working', {...workFacts.get('working'), activity: {turnStartedAt: new Date(NOW - 8 * 60_000).toISOString()}});
const partition = partitionHomeWorkItems({items: withStableIds(items, new Map()), workFacts, now: NOW, snoozedUntil: new Map()});
const lanes = {...partition, snoozedUntil: new Map(), now: NOW, isWoken: () => false, snooze: () => {}, wake: () => {}};
window.opened = [];
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
    <ConnectionsProvider defaultUrl={location.origin}><main className="home-view" style={{background: 'var(--k-bg)', color: 'var(--k-text)'}}>
      <HomeRecentWorkSection lanes={lanes} workItems={items} workFacts={workFacts}
        workLoading={false} workDegraded={false} workError={false}
        agents={[{slug: 'opencode', name: 'OpenCode', engineId: 'opencode'}]}
        remoteUnavailable={[]} remoteAuthenticationRequired={[]}
        onOpen={(item) => window.opened.push(item.id)} onRetry={() => {}} />
    </main></ConnectionsProvider>
  </QueryClientProvider>);
`;

const out = resolve('.kontourai/home-work-rows');
const TITLE = 'Automation: Main qualification red';

/** Row geometry, in CSS pixels, read from the rendered page. */
function measure() {
  const box = (element: Element) => element.getBoundingClientRect();
  const centre = (rect: DOMRect) => rect.top + rect.height / 2;
  const firstLine = (element: Element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects()[0];
  };
  const rows = [...document.querySelectorAll('[data-testid="inbox-row"]')]
    .filter((row) => row.querySelector('.inbox-row__status-column'))
    .map((row) => {
      const title = row.querySelector('.inbox-row__title-text')!;
      const word = row.querySelector('.inbox-row__word')!;
      const glyph = row.querySelector('.inbox-row__status-glyph');
      const time = row.querySelector(
        '.inbox-row__status-column > :is(.inbox-row__time, .inbox-row__elapsed)',
      );
      const column = box(row.querySelector('.inbox-row__status-column')!);
      // The right edge of what the mark draws, not of the box it sits in.
      const dot = glyph?.querySelector('.live-status-glyph__dot');
      const path = glyph?.matches('svg')
        ? glyph.querySelector('path')
        : glyph?.querySelector('svg path');
      const ink = !glyph
        ? 0
        : dot
          ? box(dot).right
          : path
            ? box(path).right +
              (0.9 * box((path as SVGPathElement).ownerSVGElement!).width) / 16
            : box(glyph).left + box(glyph).width / 2 + 6;
      const wordLines = (() => {
        const range = document.createRange();
        range.selectNodeContents(word);
        return [...range.getClientRects()];
      })();
      return {
        title: title.textContent,
        word: word.textContent,
        wordLines: wordLines.length,
        // Every status ends on the row's edge, on every line it takes.
        wordOffEdge: column.right - Math.max(...wordLines.map((r) => r.right)),
        hasTime: Boolean(time),
        // From the mark's ink to the first line of the word.
        inkGap: glyph ? firstLine(word).left - ink : 0,
        titleLeft: firstLine(title).left,
        columnRight: column.right,
        // The status sits on the title's first line.
        statusOffTitle: centre(firstLine(word)) - centre(firstLine(title)),
        // The time sits on the project line.
        timeOffProject: time
          ? centre(box(time)) -
            centre(box(row.querySelector('.inbox-row__project-line')!))
          : 0,
        // The mark sits beside the status word's first line.
        glyphOffWord: glyph ? centre(box(glyph)) - centre(firstLine(word)) : 0,
      };
    });
  const family = [...document.querySelectorAll('.inbox-row-family')].map(
    (element) => {
      const toggle = element.querySelector(':scope > .disclosure-toggle')!;
      const lines = [
        ...element.querySelectorAll(
          ':scope > .inbox-row :is(.inbox-row__project-line, .inbox-row__state)',
        ),
      ];
      return {
        height: box(toggle).height,
        // From the row's last line of text to the disclosure's label.
        gap:
          box(toggle.querySelector('.disclosure-toggle__label')!).top -
          Math.max(...lines.map((line) => box(line).bottom)),
      };
    },
  );
  const fold = document.querySelector('.home-view__repeated-toggle')!;
  return {
    rows,
    family,
    fold: {
      height: box(fold).height,
      caretLeft: box(fold.querySelector('.disclosure-toggle__caret')!).left,
      countRight: box(fold.querySelector('.count-pill')!).right,
    },
    overflow:
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  };
}

test.each([390, 1440] as const)(
  'Home folds Tasks that read the same and keeps each row on its lines at %ipx',
  async (width) => {
    mkdirSync(out, { recursive: true });
    const phone = width === 390;
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [],
      phone
        ? {
            viewport: { width, height: 844 },
            hasTouch: true,
            isMobile: true,
            deviceScaleFactor: 2,
          }
        : { viewport: { width, height: 900 } },
    );
    try {
      // The fixture aborts every request but its own page, so the
      // stylesheet's `/fonts/dm-sans-*.woff2` never arrives. macOS then
      // draws the Arial fallback; Linux CI has no Arial and falls through
      // to a wider system face, which wraps "Last known: Working".
      const fonts = resolve(import.meta.dirname, '../../public/fonts');
      await page.route('**/fonts/*', (route) => {
        const name = new URL(route.request().url()).pathname.split('/').pop()!;
        const file = resolve(fonts, name);
        if (!existsSync(file)) return route.abort();
        return route.fulfill({ path: file, contentType: 'font/woff2' });
      });
      await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      await page.evaluate(async () => {
        await document.fonts.load('650 13px "DM Sans"');
        await document.fonts.ready;
      });
      expect(
        await page.evaluate(() => document.fonts.check('650 13px "DM Sans"')),
      ).toBe(true);
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        const settle = () =>
          page.evaluate(() =>
            Promise.all(document.getAnimations().map((a) => a.finished)),
          );
        await page.getByText('Last known: Idle').first().waitFor();
        const fold = page.getByRole('button', {
          name: `${TITLE} 4 Tasks`,
        });
        const taskRows = page
          .getByTestId('inbox-row')
          .filter({ hasText: TITLE });

        // Folded: one line for the four Tasks, and the lane still counts
        // each of them with the chat beside them.
        expect(await fold.getAttribute('aria-expanded'), theme).toBe('false');
        expect(await taskRows.count(), theme).toBe(0);
        expect(
          await page
            .getByRole('heading', { name: 'Needs you · 5' })
            .isVisible(),
          theme,
        ).toBe(true);
        await settle();
        await page.screenshot({
          path: `${out}/${width}-${theme}-folded.png`,
          fullPage: true,
        });

        // Opened: four rows that lead with when each Task was created, in
        // place of the title the fold already says, which stays in each
        // row's name.
        await fold.click();
        expect(await taskRows.count(), theme).toBe(4);
        const headlines = await taskRows
          .locator('.inbox-row__title-text')
          .allTextContents();
        expect(headlines, theme).toEqual([
          expect.stringMatching(/^Created [A-Z][a-z]{2} \d{1,2}, 1:47 PM$/),
          expect.stringMatching(/^Created [A-Z][a-z]{2} \d{1,2}, 11:02 AM$/),
          expect.stringMatching(/^Created [A-Z][a-z]{2} \d{1,2}, 9:14 AM$/),
          expect.stringMatching(/^Created [A-Z][a-z]{2} \d{1,2}, 2:47 AM$/),
        ]);
        expect(
          await page
            .getByRole('button', { name: new RegExp(`^${TITLE}, Created `) })
            .count(),
          theme,
        ).toBe(4);
        // The day is said once: only the Task changed on a later day keeps
        // its own time.
        expect(
          await taskRows.evaluateAll((rows) =>
            rows.map((row) =>
              Boolean(
                row.querySelector(
                  '.inbox-row__open :is(.inbox-row__time, .inbox-row__elapsed)',
                ),
              ),
            ),
          ),
          theme,
        ).toEqual([true, false, false, false]);
        await taskRows.first().getByRole('button').first().click();
        expect(
          await page.evaluate(() => (window as any).opened),
          theme,
        ).toEqual(['task-3']);
        await page.evaluate(() => {
          (window as any).opened = [];
        });
        await page.mouse.move(0, 0);
        await settle();
        await page.screenshot({
          path: `${out}/${width}-${theme}-open.png`,
          fullPage: true,
        });

        const measured = await page.evaluate(measure);
        expect(measured.overflow, theme).toBe(0);
        // The fold's caret and count sit on the rows' text column and edge.
        const row = measured.rows.find((entry) =>
          entry.title?.startsWith('Created '),
        );
        if (phone) {
          // The idle chat is a one-line row, which has no lines to align.
          expect(measured.rows.length, theme).toBe(6);
          expect(
            Math.abs(measured.fold.caretLeft - row!.titleLeft),
            theme,
          ).toBeLessThanOrEqual(1);
          expect(
            Math.abs(measured.fold.countRight - row!.columnRight),
            theme,
          ).toBeLessThanOrEqual(1);
          expect(measured.fold.height, theme).toBeGreaterThanOrEqual(44);
          for (const entry of measured.rows) {
            const label = `${theme} ${entry.title} ${entry.word}`;
            expect(Math.abs(entry.statusOffTitle), label).toBeLessThanOrEqual(
              1.5,
            );
            expect(Math.abs(entry.timeOffProject), label).toBeLessThanOrEqual(
              1.5,
            );
            expect(Math.abs(entry.glyphOffWord), label).toBeLessThanOrEqual(
              1.5,
            );
            expect(Math.abs(entry.wordOffEdge), label).toBeLessThanOrEqual(1);
          }
          // One gap from every mark's ink to its word: the stroke, the
          // ring, the dot and the drawn icon.
          const gaps = measured.rows.map((entry) => entry.inkGap);
          expect(Math.min(...gaps), theme).toBeGreaterThanOrEqual(5);
          expect(Math.max(...gaps), theme).toBeLessThanOrEqual(7);
          // A status that fits takes one line beside a two-line title.
          expect(
            measured.rows.find((entry) => entry.word === 'Last known: Working')
              ?.wordLines,
            theme,
          ).toBe(1);
          // The two-line status is in the fixture, or the checks above
          // never met a wrapped one.
          expect(
            measured.rows.find(
              (entry) => entry.word === 'Last known: Queued to send',
            )?.wordLines,
            theme,
          ).toBe(2);
        }
        // "1 work chat" follows its row as that row's next line.
        expect(measured.family, theme).toHaveLength(4);
        for (const entry of measured.family) {
          expect(entry.gap, theme).toBeGreaterThanOrEqual(0);
          expect(entry.gap, theme).toBeLessThanOrEqual(phone ? 16 : 20);
          if (phone) expect(entry.height, theme).toBeGreaterThanOrEqual(44);
        }

        await fold.click();
        expect(await taskRows.count(), theme).toBe(0);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  180_000,
);
