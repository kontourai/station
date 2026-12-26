// @vitest-environment jsdom

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { focusPage } from '../focus-page';

const frame = () => new Promise((done) => requestAnimationFrame(done));
const named = () => document.activeElement?.getAttribute('aria-label') ?? null;

beforeEach(() => {
  document.body.innerHTML = `
    <main id="station-main" tabindex="-1" aria-label="page">
      <div class="start-composer"><textarea aria-label="page box"></textarea></div>
    </main>
    <section id="chat-dock" class="chat-dock">
      <button aria-label="tab"></button>
      <div class="chat-input"><textarea aria-label="chat box"></textarea></div>
    </section>
    <button aria-label="elsewhere"></button>`;
  // jsdom lays nothing out; what is not hidden counts as on screen.
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (
    this: Element,
  ) {
    return (this.closest('[hidden]') ? [] : [{}]) as unknown as DOMRectList;
  });
});
afterEach(() => vi.restoreAllMocks());

const press = (name: string) =>
  document.querySelector<HTMLElement>(`[aria-label="${name}"]`)?.focus();

test('a closed panel gives the keyboard to the page’s message box', async () => {
  focusPage(document.activeElement);
  await frame();
  expect(named()).toBe('page box');
});

test('it never takes the cursor from somebody who has gone on', async () => {
  focusPage(document.activeElement);
  press('elsewhere');
  await frame();
  expect(named()).toBe('elsewhere');
});

test('the chat’s shortcut waits for the message box of a chat that opens', async () => {
  const box = document.querySelector<HTMLElement>('.chat-input')!;
  box.hidden = true;
  focusPage(document.activeElement, false);
  await frame();
  expect(named()).toBeNull();
  box.hidden = false;
  await frame();
  expect(named()).toBe('chat box');
});

test('hidden again it gives the keyboard back only if the chat had it', async () => {
  document.getElementById('chat-dock')?.classList.add('is-collapsed');
  focusPage(document.activeElement, false);
  await frame();
  expect(named()).toBeNull();
  focusPage(document.activeElement, true);
  await frame();
  expect(named()).toBe('page box');
});
