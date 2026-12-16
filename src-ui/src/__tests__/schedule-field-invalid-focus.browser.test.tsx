import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * After the Station refuses a name (HTTP 409 `job_name_taken`), the form
 * focuses Name. Live, the field's focus rule then replaced its danger border
 * with the accent, so the field stopped saying where the problem was. This
 * loads the real token and scheduler stylesheets in Chromium, focuses a
 * refused field and a plain one, and compares their computed borders.
 */
const fixture = `
  document.getElementById('root').innerHTML =
    '<div class="schedule__field"><input id="refused" aria-invalid="true" /></div>' +
    '<div class="schedule__field"><input id="plain" /></div>' +
    '<span id="danger" style="color: var(--st-danger)"></span>' +
    '<span id="accent" style="color: var(--accent-primary)"></span>';
`;

const read = `(() => {
  const color = (id) => getComputedStyle(document.getElementById(id)).color;
  const field = (id) => {
    document.getElementById(id).focus();
    const style = getComputedStyle(document.getElementById(id));
    return { border: style.borderTopColor, ring: style.boxShadow };
  };
  return {
    danger: color('danger'),
    accent: color('accent'),
    refused: field('refused'),
    plain: field('plain'),
  };
})()`;

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a refused field keeps its danger border while focused, under the accent ring`, async () => {
    const { page, browser, errors } = await scrollBrowserFixture(fixture, [], {
      colorScheme: theme,
    });
    try {
      await page.addStyleTag({
        content: [
          resolveCssImports(resolve('src-ui/src/index.css')),
          resolveCssImports(resolve('src-ui/src/views/ScheduleView.css')),
          // The field eases its border on focus; read the settled colour.
          '* { transition: none !important; }',
        ].join('\n'),
      });
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const measured = (await page.evaluate(read)) as {
        danger: string;
        accent: string;
        refused: { border: string; ring: string };
        plain: { border: string; ring: string };
      };

      expect(measured.danger).not.toBe(measured.accent);
      // The refused field says where: its edge is the danger tone, focused.
      expect(measured.refused.border).toBe(measured.danger);
      // It still shows focus: the same ring a plain focused field gets.
      expect(measured.refused.ring).not.toBe('none');
      expect(measured.refused.ring).toBe(measured.plain.ring);
      // A plain field keeps its accent edge on focus.
      expect(measured.plain.border).toBe(measured.accent);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 90_000);
}
