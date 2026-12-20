import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * #4692: the density tokens as Chromium applies them from the real index.css,
 * where the shared kit's own `:root { --k-text-sm }` loads after tokens.css.
 * Comfortable (13px) is the default with no attribute and with
 * `data-density="comfortable"`; Compact is the kit's 12.5px `--k-text-sm` as
 * body and keeps the 12px meta floor (#4403), and also tightens the rhythm roles (row
 * padding, control height, gutters) while the 44px touch floor stays. Reduced
 * motion collapses the motion tokens. The real startup script stamps both choices
 * before first paint.
 */
const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const KIT_TEXT_SM = (() => {
  const kit = readFileSync(
    resolve(REPO_ROOT, 'node_modules/@kontourai/ui/tokens/tokens.css'),
    'utf8',
  );
  const match = /--k-text-sm:\s*([\d.]+)px/.exec(kit);
  if (!match) throw new Error('@kontourai/ui tokens.css has no --k-text-sm');
  return Number(match[1]);
})();
const STARTUP_SCRIPT = readFileSync(
  resolve(REPO_ROOT, 'src-ui/public/startup-theme.js'),
  'utf8',
);

const fixture = `
const probe = (name, size) => {
  const element = document.createElement('span');
  element.dataset.probe = name;
  element.style.fontSize = size;
  element.textContent = name;
  document.getElementById('root').append(element);
};
probe('base', 'var(--st-body)');
probe('body', 'var(--k-text-sm)');
probe('label', 'var(--st-meta)');
const island = document.createElement('div');
island.dataset.theme = 'light';
island.dataset.probe = 'island';
document.getElementById('root').append(island);
`;

test('#4692: Comfortable is the 13px default; Compact is 12.5px body and keeps the 12px meta floor; Reduced motion collapses motion', async () => {
  // The kit's own value is what Compact must keep matching.
  expect(KIT_TEXT_SM).toBe(12.5);
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await page.locator('[data-probe="base"]').waitFor();
    const measure = (density: string | null, motion: string | null = null) =>
      page.evaluate(
        ([d, m]) => {
          const root = document.documentElement;
          if (d === null) root.removeAttribute('data-density');
          else root.setAttribute('data-density', d);
          if (m === null) root.removeAttribute('data-motion');
          else root.setAttribute('data-motion', m);
          const size = (name: string) =>
            Number.parseFloat(
              getComputedStyle(
                document.querySelector(`[data-probe="${name}"]`)!,
              ).fontSize,
            );
          return {
            base: size('base'),
            body: size('body'),
            label: size('label'),
            motion: getComputedStyle(root)
              .getPropertyValue('--motion-base')
              .trim(),
          };
        },
        [density, motion] as const,
      );

    const comfortable = { base: 13, body: 13, label: 12 };
    expect(await measure(null)).toMatchObject(comfortable);
    expect(await measure('comfortable')).toMatchObject(comfortable);
    // An unknown value (a newer client's density) reads as the default.
    expect(await measure('roomy')).toMatchObject(comfortable);
    // Compact is the kit's 12.5px body and keeps the 12px meta floor (DQ-V4).
    expect(await measure('compact')).toMatchObject({
      base: KIT_TEXT_SM,
      body: KIT_TEXT_SM,
      label: 12,
    });

    // The rhythm roles follow the same attribute (the visual system's
    // step 0). A nested theme scope redeclares colour roles only, so it must
    // keep the person's density; the touch floor never moves.
    const rhythm = async (density: string | null, width = 1280) => {
      await page.setViewportSize({ width, height: 800 });
      return page.evaluate((d) => {
        const root = document.documentElement;
        if (d === null) root.removeAttribute('data-density');
        else root.setAttribute('data-density', d);
        const read = (element: Element) => {
          const style = getComputedStyle(element);
          return Object.fromEntries(
            [
              '--st-row-y',
              '--st-control-h',
              '--st-space-section',
              '--st-space-page',
              '--st-card-pad',
              '--st-touch',
            ].map((name) => [name, style.getPropertyValue(name).trim()]),
          );
        };
        return {
          root: read(root),
          island: read(document.querySelector('[data-probe="island"]')!),
        };
      }, density);
    };
    const comfortableRhythm = {
      '--st-row-y': '10px',
      '--st-control-h': '32px',
      '--st-space-section': '28px',
      '--st-space-page': '32px',
      '--st-card-pad': '16px',
      '--st-touch': '44px',
    };
    const compactRhythm = {
      '--st-row-y': '6px',
      '--st-control-h': '28px',
      '--st-space-section': '20px',
      '--st-space-page': '24px',
      '--st-card-pad': '12px',
      '--st-touch': '44px',
    };
    expect(await rhythm(null)).toEqual({
      root: comfortableRhythm,
      island: comfortableRhythm,
    });
    expect(await rhythm('compact')).toEqual({
      root: compactRhythm,
      island: compactRhythm,
    });

    // The phone has its own gutter and taller controls in either density;
    // the touch floor is the same 44px.
    const phoneRhythm = {
      '--st-row-y': '10px',
      '--st-control-h': '36px',
      '--st-space-section': '28px',
      '--st-space-page': '16px',
      '--st-card-pad': '16px',
      '--st-touch': '44px',
    };
    for (const density of ['comfortable', 'compact']) {
      const { root } = await rhythm(density, 390);
      expect(root, density).toMatchObject(phoneRhythm);
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // Station's base step is the kit's --k-dur, resolved through the real
    // cascade (tokens.css reads it with var()).
    expect((await measure('compact')).motion).toBe('0.16s');
    expect((await measure('compact', 'reduce')).motion).toBe('0.01ms');

    // The startup script stamps the saved choices before first paint.
    const stamped = (values: Record<string, unknown> | null) =>
      page.evaluate(
        ([script, saved]) => {
          const root = document.documentElement;
          root.removeAttribute('data-density');
          root.removeAttribute('data-motion');
          localStorage.clear();
          if (saved)
            localStorage.setItem(
              'station-device-settings-v1',
              JSON.stringify({ version: 1, values: saved }),
            );
          new Function(script)();
          return {
            density: root.getAttribute('data-density'),
            motion: root.getAttribute('data-motion'),
          };
        },
        [STARTUP_SCRIPT, values] as const,
      );
    expect(await stamped(null)).toEqual({
      density: 'comfortable',
      motion: null,
    });
    expect(await stamped({ motion: 'expressive' })).toEqual({
      density: 'comfortable',
      motion: 'expressive',
    });
    expect(await stamped({ motion: 'surprise' })).toEqual({
      density: 'comfortable',
      motion: null,
    });
    expect(await stamped({ density: 'compact', motion: 'reduce' })).toEqual({
      density: 'compact',
      motion: 'reduce',
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('both Reduced Motion settings apply style changes without starting a CSS transition', async () => {
  const { browser, page, errors } = await scrollBrowserFixture('');
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const changeOpacity = (appearanceReduced: boolean) =>
      page.evaluate((reduce) => {
        const root = document.documentElement;
        if (reduce) root.dataset.motion = 'reduce';
        else delete root.dataset.motion;
        const target = document.createElement('div');
        target.style.cssText = 'opacity: 1; transition: opacity 200ms linear';
        document.body.append(target);
        const before = getComputedStyle(target).opacity;
        target.style.opacity = '0.4';
        const transitions = target
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition).length;
        const after = getComputedStyle(target).opacity;
        target.remove();
        return { before, after, transitions };
      }, appearanceReduced);

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await changeOpacity(false)).toMatchObject({
      before: '1',
      transitions: 1,
    });
    const appearance = await changeOpacity(true);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const device = await changeOpacity(false);
    expect({ appearance, device }).toEqual({
      appearance: { before: '1', after: '0.4', transitions: 0 },
      device: { before: '1', after: '0.4', transitions: 0 },
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
