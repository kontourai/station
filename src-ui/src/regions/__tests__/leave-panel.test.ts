/** @vitest-environment jsdom */

import { afterEach, expect, test, vi } from 'vitest';
import { focusPage, panelHasFocus } from '../leave-panel';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function shell(page: string) {
  // Nothing is laid out here, so an element counts as shown unless it says not.
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (
    this: Element,
  ) {
    return (this.closest('[hidden]') ? [] : [{}]) as unknown as DOMRectList;
  });
  document.body.innerHTML = `<div class="app__main">
    <main id="station-main" tabindex="-1">${page}</main>
    <section data-region="right"><button id="tool">Commit</button></section>
    <section data-region="bottom"></section></div>`;
}

const settled = async () => {
  await vi.dynamicImportSettled();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
};

test('only the panel that has the keyboard says so', () => {
  shell('');
  document.getElementById('tool')?.focus();
  expect(panelHasFocus('right')).toBe(true);
  expect(panelHasFocus('bottom')).toBe(false);
});

test('the page’s message box takes the keyboard, not one that is out of sight', async () => {
  shell(`<div class="chat-input" hidden><textarea id="covered"></textarea></div>
    <div class="start-composer"><textarea id="box"></textarea></div>`);
  focusPage();
  await settled();
  expect(document.activeElement?.id).toBe('box');
});

test('a page without a message box takes it itself', async () => {
  shell('<h1>Tasks</h1>');
  focusPage();
  await settled();
  expect(document.activeElement?.id).toBe('station-main');
});
