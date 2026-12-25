import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import { waitForPickerPaint } from '../../../__tests__/approval-picker-fixture';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';
import { COORDINATOR_PRODUCT_NAME } from '../../../lib/productNames';

// The server cuts a derived title at 120 characters, mid-word.
const TITLE =
  'Can you help me clean up my station chat inbox.. any outstanding work can be resumed, everything else gets settled or m…';

// The production header and its More sheet, fed the rows ChatDock builds for a
// project chat whose first turn is still running.
const fixture = `
import React, {createRef} from 'react';
import {createRoot} from 'react-dom/client';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {KeyboardShortcutsProvider} from './src-ui/src/contexts/KeyboardShortcutsContext';
import {ChatWorkspaceHeader} from './src-ui/src/components/chat-dock/ChatWorkspaceHeader';
import {actionsForSurface, buildChatActions} from './src-ui/src/components/chat-dock/chatHeaderActions';
const noop = () => {};
const chrome = {canMaximize:false, isDockMaximized:false, isDockOpen:true,
  availableDockSlotPlacements:['bottom'], effectiveDockSlotPlacement:'bottom',
  toggleDockMaximize:noop, setRegionOpen:noop, onHeaderDragPointerDown:noop,
  onHeaderDragClickCapture:noop};
const actions = [
  {key:'rename', label:'Rename', haspopup:'dialog', onSelect:noop},
  ...actionsForSurface(buildChatActions({
    workspacePreview:true, projectSlug:'station',
    openInCoding:{label:'Open in Coding', onSelect:noop},
    sideChat:{onSelect:noop, disabledReason:'No finished reply yet'},
    taskContext:{checked:false, onToggle:noop},
    browseTurns:noop,
    turnIntoTask:{shaping:false, onSelect:noop},
    chatCommands:[
      {key:'put-in-orbit', label:'Put in Orbit…', onSelect:noop},
      {key:'private-memory', label:'Private memory', haspopup:'dialog', onSelect:noop},
      {key:'coordinator-designate', label:${JSON.stringify(`Make this ${COORDINATOR_PRODUCT_NAME}`)}, onSelect:noop},
    ],
    phone:{onNewChat:noop, openProject:{name:'Station', onSelect:noop}},
    onOpenInChats:noop,
    onChatSettings:noop,
  }), 'phone'),
  {key:'close-chat', group:'settings', label:'Close chat', onSelect:noop},
  {key:'summary', label:'Add summary', onSelect:noop},
  {key:'switch-agent', label:'Switch agent…', haspopup:'dialog', disabled:true,
    disabledReason:'Wait for the current turn to finish.', onSelect:noop},
  {key:'fresh-context', label:'Start fresh context…', haspopup:'dialog', onSelect:noop},
  {key:'event-replay', group:'developer', label:'Event replay', onSelect:noop},
];
createRoot(document.getElementById('root')).render(
  <KeyboardShortcutsProvider><NavigationProvider>
    <ChatWorkspaceHeader chrome={chrome} title={${JSON.stringify(TITLE)}}
      isMobile fullscreen={false} paletteAnchor={createRef()}
      details={{open:false, trigger:createRef(), onOpen:noop}} actions={actions} />
  </NavigationProvider></KeyboardShortcutsProvider>);
`;

/** Geometry of the open sheet, in CSS pixels. */
function measure(page: Page) {
  return page.getByRole('dialog', { name: 'More' }).evaluate((sheet) => {
    const box = (el: Element) => el.getBoundingClientRect();
    const textLeft = (el: Element) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode()!;
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().left;
    };
    const panel = sheet.closest('.responsive-surface-panel') ?? sheet;
    const list = sheet.querySelector('.action-overflow__sheet-rows')!;
    const header = sheet.querySelector('.responsive-dialog-header')!;
    const title = header.querySelector('strong')!;
    const rows = [...list.querySelectorAll('[role^="menuitem"]')].map((row) => {
      const mark =
        row.querySelector('.menu-row__glyph') ??
        row.querySelector('.disclosure-toggle__caret')!;
      const style = getComputedStyle(row);
      const copy = row.cloneNode(true) as Element;
      for (const hidden of copy.querySelectorAll('[aria-hidden="true"]'))
        hidden.remove();
      return {
        name: row.getAttribute('aria-label') ?? copy.textContent ?? '',
        nested: Boolean(row.closest('.action-overflow__group-rows')),
        top: box(row).top,
        bottom: box(row).bottom,
        height: box(row).height,
        markLeft: box(mark).left,
        markWidth: box(mark).width,
        labelLeft: textLeft(row),
        fill: style.backgroundColor,
        tap: style.getPropertyValue('-webkit-tap-highlight-color'),
        font: style.fontFamily,
      };
    });
    const hint = list.querySelector('.action-overflow__hint');
    return {
      viewport: innerHeight,
      panelTop: box(panel).top,
      panelBottom: box(panel).bottom,
      headerTop: box(header).top,
      titleLeft: textLeft(title),
      titleLines: Math.round(
        box(title).height / parseFloat(getComputedStyle(title).lineHeight),
      ),
      listBottom: box(list).bottom,
      listPaddingBottom: parseFloat(getComputedStyle(list).paddingBottom),
      overflows: list.scrollHeight > list.clientHeight,
      focusedRow: Boolean(
        document.activeElement?.closest('[role^="menuitem"]'),
      ),
      hintFont: hint ? getComputedStyle(hint).fontFamily : undefined,
      rows,
    };
  });
}

test('the phone chat menu fits one screen, on one grid, at 390px in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    // The app's cascade order. `main.tsx` imports the App tree, and with it
    // every eager component sheet (this menu's, and the shared controls the
    // Header loads), before `index.css`, so the entry sheet comes last.
    await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../../control-surfaces.css'),
        ) +
        resolveCssImports(resolve(import.meta.dirname, '../../../index.css')),
    });
    const out = resolve('.kontourai/chat-menu');
    mkdirSync(out, { recursive: true });
    const group = (name: string) =>
      page.getByRole('menuitem', { name, exact: true });
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      await page.getByRole('button', { name: 'More' }).click();
      const sheet = page.getByRole('dialog', { name: 'More' });
      await sheet.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await waitForPickerPaint(page);
      await page.screenshot({ path: `${out}/390-${theme}.png` });

      const folded = await measure(page);
      const where = `folded, ${theme}`;
      expect(folded.rows.map((row) => row.name)).toEqual([
        'Details',
        'Rename',
        'Jump to a turn…',
        'Make this a Task',
        'Agent',
        // A group with one row shows that row instead of its own name.
        'Put in Orbit…',
        'View',
        'Event replay',
        'New chat',
        'Close chat',
      ]);
      // The whole first screen shows without scrolling, clear of the edges.
      expect(folded.overflows, where).toBe(false);
      expect(folded.panelTop, where).toBeGreaterThanOrEqual(8);
      expect(folded.panelBottom, where).toBeLessThanOrEqual(
        folded.viewport - 8,
      );
      expect(folded.titleLines, where).toBeLessThanOrEqual(2);
      // One row height, one mark column under the title, one label column.
      for (const row of folded.rows) {
        expect(row.height, `${row.name} ${where}`).toBe(44);
        expect(
          Math.abs(row.markLeft - folded.rows[0]!.markLeft),
          `${row.name} mark ${where}`,
        ).toBeLessThanOrEqual(0.5);
        expect(row.markWidth, `${row.name} mark ${where}`).toBe(16);
        expect(
          Math.abs(row.labelLeft - folded.rows[0]!.labelLeft),
          `${row.name} label ${where}`,
        ).toBeLessThanOrEqual(0.5);
        // No row is marked when the sheet opens, and a touch adds no
        // highlight of the browser's own.
        expect(row.fill, `${row.name} fill ${where}`).toBe('rgba(0, 0, 0, 0)');
        expect(row.tap, `${row.name} tap ${where}`).toBe('rgba(0, 0, 0, 0)');
      }
      expect(folded.focusedRow, where).toBe(false);
      expect(
        Math.abs(folded.titleLeft - folded.rows[0]!.markLeft),
        `title over the mark column, ${where}`,
      ).toBeLessThanOrEqual(1);

      // View: a value beside a row is set in the row's own face.
      await group('View').click();
      await waitForPickerPaint(page);
      await page.screenshot({ path: `${out}/390-${theme}-view.png` });
      const view = await measure(page);
      const viewRows = view.rows.filter((row) => row.nested);
      expect(viewRows.map((row) => row.name)).toEqual([
        'Add summary',
        'Task context',
        'Open project',
        'Open in Chats',
        'Open in Coding',
      ]);
      expect(view.hintFont).toBe(viewRows[0]!.font);
      for (const row of viewRows) {
        expect(row.height, `${row.name} ${theme}`).toBe(44);
        // A group's rows step in by one mark: their marks sit under its name.
        expect(
          Math.abs(row.markLeft - folded.rows[0]!.labelLeft),
          `${row.name} indent ${theme}`,
        ).toBeLessThanOrEqual(0.5);
      }

      // Agent: the refused row stays on the label grid and the row height.
      await group('Agent').click();
      await waitForPickerPaint(page);
      await page.screenshot({ path: `${out}/390-${theme}-agent.png` });
      const agent = await measure(page);
      const agentRows = agent.rows.filter((row) => row.nested);
      expect(agentRows.map((row) => row.name)).toEqual([
        'Switch agent…',
        'Start fresh context…',
        'Private memory',
        `Make this ${COORDINATOR_PRODUCT_NAME}`,
      ]);
      for (const row of agentRows) {
        expect(
          Math.abs(row.labelLeft - agentRows[1]!.labelLeft),
          `${row.name} label ${theme}`,
        ).toBeLessThanOrEqual(0.5);
        // The reason sits under "Switch agent…" inside the one row height.
        expect(row.height, `${row.name} ${theme}`).toBe(44);
      }
      expect(agent.panelBottom).toBeLessThanOrEqual(agent.viewport - 8);

      // A short screen: the title stays, the rows scroll, and the last row
      // ends above the sheet's edge.
      await page.setViewportSize({ width: 390, height: 520 });
      // The surface follows the visual viewport a frame after the resize.
      await page.waitForFunction(
        () =>
          document
            .querySelector('.action-overflow__sheet')!
            .getBoundingClientRect().bottom <= innerHeight,
      );
      await waitForPickerPaint(page);
      const short = await measure(page);
      expect(short.overflows, `short ${theme}`).toBe(true);
      expect(short.panelBottom).toBeLessThanOrEqual(short.viewport - 8);
      await sheet
        .locator('.action-overflow__sheet-rows')
        .evaluate((list) => list.scrollTo(0, list.scrollHeight));
      await page.screenshot({ path: `${out}/390-${theme}-short-end.png` });
      const end = await measure(page);
      expect(end.headerTop, `title stays, ${theme}`).toBe(short.headerTop);
      expect(end.listPaddingBottom).toBeGreaterThanOrEqual(8);
      expect(
        end.rows.at(-1)!.bottom,
        `Close chat above the edge, ${theme}`,
      ).toBeLessThanOrEqual(end.listBottom - end.listPaddingBottom + 0.5);

      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
