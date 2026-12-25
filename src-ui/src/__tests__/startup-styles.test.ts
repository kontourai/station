// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest';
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
  afterEach(() => {
    for (const link of links()) link.remove();
  });

  test('nothing is asked for when all of them are here', async () => {
    const link = startLink('/assets/index-a.css', true);
    await restoreStartupStyles();
    expect(links()).toEqual([link]);
  });

  test('one that was lost is asked for again in its own place, once a try', async () => {
    startLink('/assets/index-a.css', false);
    startLink('/assets/later.css', true);
    const first = restoreStartupStyles();
    links()[0]!.dispatchEvent(new Event('error'));
    await expect(first).rejects.toMatchObject({ lost: true });

    const second = restoreStartupStyles();
    links()[0]!.dispatchEvent(new Event('load'));
    await expect(second).resolves.toBeDefined();
    expect(links().map((link) => link.getAttribute('href'))).toEqual([
      '/assets/index-a.css',
      '/assets/later.css',
    ]);
  });
});
