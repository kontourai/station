// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { restoreStartupStyles } from '../lib/startup-styles';

function startLink(href: string, arrived: boolean) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.setAttribute('href', href);
  Object.defineProperty(link, 'sheet', { value: arrived ? {} : null });
  document.head.append(link);
  return link;
}
const links = () => [
  ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
];

describe("the document's own stylesheets", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    for (const link of links()) link.remove();
  });

  test('nothing waits when all of them are here', () => {
    startLink('/assets/index-a.css', true);
    expect(restoreStartupStyles()).toBeUndefined();
  });

  test('one that was lost is asked for again in its own place', async () => {
    startLink('/assets/index-a.css', false);
    startLink('/assets/later.css', true);
    const restored = restoreStartupStyles();
    await vi.advanceTimersByTimeAsync(250);
    links()[0]!.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(1_000);
    links()[0]!.dispatchEvent(new Event('load'));
    await expect(restored).resolves.toBeDefined();
    expect(links().map((link) => link.getAttribute('href'))).toEqual([
      '/assets/index-a.css',
      '/assets/later.css',
    ]);
  });

  test('one that stays away ends the wait, so the page can say so', async () => {
    startLink('/assets/index-a.css', false);
    const restored = restoreStartupStyles();
    const ended = expect(restored).rejects.toThrow("Couldn't load");
    for (const pause of [250, 1_000, 3_000]) {
      await vi.advanceTimersByTimeAsync(pause);
      links()[0]!.dispatchEvent(new Event('error'));
    }
    await ended;
  });
});
