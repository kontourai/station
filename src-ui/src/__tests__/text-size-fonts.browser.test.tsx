import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Text size, Interface font and Code font as Chromium applies them from the
 * real stylesheets: the page title, a sidebar row, a chat message and a code
 * block each measured in px and in the family that painted them, as the
 * setting changes, with Compact on and off. The real startup script is run too,
 * because it, not React, is what makes the first paint right.
 */
const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const STARTUP_SCRIPT = readFileSync(
  resolve(REPO_ROOT, 'src-ui/public/startup-theme.js'),
  'utf8',
);
const css = (path: string) =>
  resolveCssImports(resolve(REPO_ROOT, 'src-ui/src', path));

const fixture = `
import {createRoot} from 'react-dom/client';
import {Button} from './src-ui/src/components/Button';
import {
  applyCodeFont,
  applyInterfaceFont,
  applyTextSize,
  scaledPx,
} from './src-ui/src/lib/font-preferences';
document.getElementById('root').innerHTML = [
  '<h1 class="page__title" data-probe="title">Page</h1>',
  '<h2 data-probe="heading" style="font-size: var(--st-title)">Title role</h2>',
  '<div class="sidebar__recent-task"><span data-probe="row">Row</span></div>',
  '<div class="message assistant" data-probe="chat" style="font-size:' + scaledPx(14) + '">Hi</div>',
  '<div class="code-block-frame"><div class="code-block-body"><code data-probe="code">x</code></div></div>',
  '<span data-probe="kit" style="font: var(--k-text-md) var(--k-font-ui)">Kit</span>',
  '<code data-probe="kitCode" style="font-family:var(--k-font-mono)">Sample</code>',
  '<div id="actions"></div>',
  '<span data-probe="meta" style="font-size: var(--st-meta)">Meta</span>',
].join('');
createRoot(document.getElementById('actions')).render(<Button data-probe="action">Invite</Button>);
window.typography = {
  set(choice) {
    const root = document.documentElement;
    if ('density' in choice) {
      if (choice.density) root.setAttribute('data-density', choice.density);
      else root.removeAttribute('data-density');
    }
    if ('size' in choice) applyTextSize(root, choice.size);
    if ('ui' in choice) applyInterfaceFont(root, choice.ui);
    if ('code' in choice) applyCodeFont(root, choice.code);
  },
};
`;

type Probes = Record<string, { size: number; family: string }>;

test('Text size and fonts change what the page paints, in either density, and the startup script applies them before React', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    for (const file of ['dm-sans-latin.woff2', 'jetbrains-mono-latin.woff2']) {
      await page.route(`**/fonts/${file}`, (route) =>
        route.fulfill({
          path: resolve(REPO_ROOT, 'src-ui/public/fonts', file),
          contentType: 'font/woff2',
        }),
      );
    }
    for (const path of [
      'index.css',
      'components/page-frame/page-frame.css',
      'components/project-sidebar/ProjectSidebar.css',
      'components/chat/CodeBlockFrame.css',
    ])
      await page.addStyleTag({ content: css(path) });
    await page.locator('[data-probe="title"]').waitFor();
    await page.getByRole('button', { name: 'Invite' }).waitFor();
    for (const family of ['DM Sans', 'JetBrains Mono']) {
      expect(
        await page.evaluate(
          async (name) =>
            (await document.fonts.load(`400 16px "${name}"`)).length,
          family,
        ),
      ).toBeGreaterThan(0);
    }
    // Desktop widths: the phone sets its own (smaller) page title role.
    await page.setViewportSize({ width: 1280, height: 800 });

    const read = (): Promise<Probes> =>
      page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll('[data-probe]')].map((element) => {
            const style = getComputedStyle(element);
            return [
              (element as HTMLElement).dataset.probe,
              {
                size: Number.parseFloat(style.fontSize),
                family: style.fontFamily,
              },
            ];
          }),
        ),
      );
    const set = (choice: Record<string, unknown>) =>
      page.evaluate(
        (value) =>
          (
            window as unknown as {
              typography: { set(choice: Record<string, unknown>): void };
            }
          ).typography.set(value),
        choice,
      );

    // 100% and no font choice: the designed sizes, Station's own families.
    const base = await read();
    expect(base.title.size).toBe(28);
    expect(base.heading.size).toBe(22);
    expect(base.row.size).toBe(13);
    expect(base.code.size).toBe(13);
    expect(base.chat.size).toBe(14);
    expect(base.meta.size).toBe(12);
    expect(base.kit.size).toBe(14);
    expect(base.title.family).toMatch(/^"?DM Sans/);
    expect(base.code.family).toMatch(/^"?JetBrains Mono/);
    expect(base.kit.family).toBe(base.title.family);
    expect(base.action.family).toBe(base.title.family);
    expect(base.kitCode.family).toBe(base.code.family);
    expect(
      await page.evaluate(() => document.documentElement.style.cssText),
    ).toBe('');

    // Text size scales text on every surface, kit components included.
    for (const percent of [90, 125]) {
      await set({ size: percent });
      const scale = percent / 100;
      const scaled = await read();
      expect(scaled.title.size, `title at ${percent}`).toBeCloseTo(
        28 * scale,
        2,
      );
      expect(scaled.heading.size, `heading at ${percent}`).toBeCloseTo(
        22 * scale,
        2,
      );
      expect(scaled.row.size, `row at ${percent}`).toBeCloseTo(13 * scale, 2);
      expect(scaled.code.size, `code at ${percent}`).toBeCloseTo(13 * scale, 2);
      expect(scaled.chat.size, `chat at ${percent}`).toBeCloseTo(14 * scale, 2);
      expect(scaled.meta.size, `meta at ${percent}`).toBeCloseTo(12 * scale, 2);
      expect(scaled.kit.size, `kit at ${percent}`).toBeCloseTo(14 * scale, 2);
    }

    // Compact still applies, and composes with the size: the base and the
    // title step down, the meta size does not, and everything scales.
    await set({ size: 125, density: 'compact' });
    const compact = await read();
    expect(compact.row.size).toBeCloseTo(12.5 * 1.25, 2);
    expect(compact.heading.size).toBeCloseTo(20 * 1.25, 2);
    // The page title is the hero role, which Compact does not step down.
    expect(compact.title.size).toBeCloseTo(28 * 1.25, 2);
    expect(compact.meta.size).toBeCloseTo(12 * 1.25, 2);
    await set({ size: 100 });
    const compactOnly = await read();
    expect(compactOnly.row.size).toBe(12.5);
    expect(compactOnly.heading.size).toBe(20);
    expect(compactOnly.title.size).toBe(28);
    // Back at 100% the scale is not left on the root.
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--st-font-scale'),
      ),
    ).toBe('');
    await set({ density: null });

    // The fonts reach the page, the kit's components and code, independently.
    await set({ ui: 'serif' });
    const interfaceOnly = await read();
    expect(interfaceOnly.action.family).toBe(interfaceOnly.title.family);
    expect(interfaceOnly.kitCode.family).toBe(base.code.family);
    await set({ code: 'courier' });
    const fonts = await read();
    expect(fonts.title.family).toMatch(/^Georgia/);
    expect(fonts.row.family).toMatch(/^Georgia/);
    expect(fonts.kit.family).toMatch(/^Georgia/);
    expect(fonts.code.family).toMatch(/Courier/);
    expect(fonts.title.size).toBe(28);
    await set({ ui: 'default' });
    const codeOnly = await read();
    expect(codeOnly.action.family).toBe(base.title.family);
    expect(codeOnly.kitCode.family).toBe(fonts.code.family);

    await set({ ui: 'custom:Fira Code', code: 'custom:Cascadia Mono' });
    const custom = await read();
    expect(custom.title.family).toMatch(/^"Fira Code", system-ui/);
    expect(custom.kit.family).toMatch(/^"Fira Code"/);
    expect(custom.code.family).toMatch(/^"Cascadia Mono", ui-monospace/);

    // A name that could leave its quotes is not applied, and nothing else on
    // the page is touched by it.
    for (const hostile of [
      'custom:x"; } body { display: none',
      'custom:Fira Code", Arial',
      'custom:a;b',
      'custom:url(x)',
      `custom:${'A'.repeat(65)}`,
      'custom:',
    ]) {
      await set({ ui: hostile, code: hostile });
      const refused = await read();
      expect(refused.title.family, hostile).toMatch(/^"?DM Sans/);
      expect(refused.code.family, hostile).toMatch(/^"?JetBrains Mono/);
      expect(
        await page.evaluate(() => getComputedStyle(document.body).display),
        hostile,
      ).not.toBe('none');
    }

    // Reset returns to Station's own.
    await set({ ui: 'default', code: 'default', size: 100 });
    expect(
      await page.evaluate(() => document.documentElement.style.cssText),
    ).toBe('');

    // First paint: the startup script reads the device envelope and applies the
    // choice with no application code running.
    const boot = (values: Record<string, unknown> | null) =>
      page.evaluate(
        ([script, saved]) => {
          const root = document.documentElement;
          root.removeAttribute('style');
          localStorage.clear();
          if (saved)
            localStorage.setItem(
              'station-device-settings-v1',
              JSON.stringify({ version: 1, values: saved }),
            );
          new Function(script)();
          const title = getComputedStyle(
            document.querySelector('[data-probe="title"]')!,
          );
          const code = getComputedStyle(
            document.querySelector('[data-probe="code"]')!,
          );
          return {
            style: root.getAttribute('style') ?? '',
            titleSize: Number.parseFloat(title.fontSize),
            titleFamily: title.fontFamily,
            actionFamily: getComputedStyle(document.querySelector('button')!)
              .fontFamily,
            codeFamily: code.fontFamily,
          };
        },
        [STARTUP_SCRIPT, values] as const,
      );
    const none = await boot(null);
    expect(none.style).toBe('');
    expect(none.titleSize).toBe(28);
    expect(none.actionFamily).toBe(base.title.family);
    const saved = await boot({
      textSize: 125,
      interfaceFont: 'serif',
      codeFont: 'custom:Fira Code',
    });
    expect(saved.titleSize).toBeCloseTo(35, 2);
    expect(saved.titleFamily).toMatch(/^Georgia/);
    expect(saved.actionFamily).toBe(saved.titleFamily);
    expect(saved.codeFamily).toMatch(/^"Fira Code"/);
    // A size the registry refuses (out of range, fractional) is 100%, exactly
    // what the settings store will say a moment later, so nothing flashes.
    for (const textSize of [400, 84, 131, 112.4]) {
      const refusedSize = await boot({ textSize });
      expect(refusedSize.style, String(textSize)).toBe('');
      expect(refusedSize.titleSize, String(textSize)).toBe(28);
    }
    // The ends of the range are accepted.
    expect((await boot({ textSize: 130 })).titleSize).toBeCloseTo(28 * 1.3, 2);
    expect((await boot({ textSize: 85 })).titleSize).toBeCloseTo(28 * 0.85, 2);
    // A bad family is the default, and an unknown preset (a newer client's) is
    // the default.
    const refused = await boot({
      textSize: 'big',
      interfaceFont: 'custom:x"; } body { display: none',
      codeFont: 'comic-sans',
    });
    expect(refused.style).toBe('');
    expect(refused.titleSize).toBe(28);
    expect(refused.titleFamily).toMatch(/^"?DM Sans/);
    expect(refused.codeFamily).toMatch(/^"?JetBrains Mono/);
    // A malformed envelope is no choice, not an error.
    await page.evaluate(() =>
      localStorage.setItem('station-device-settings-v1', '{'),
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
