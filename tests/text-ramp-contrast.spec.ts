import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { backgroundPaint, contrastRatio } from './helpers/color-contrast';
import { test } from './helpers/fixture-audit';

/**
 * The four-rung text ramp — primary / secondary / tertiary / muted — and the
 * two shared chrome rules that carry it, measured on the surfaces they
 * actually land on.
 *
 * `status-token-contrast.spec.ts` owns the *semantic* families (error, danger,
 * success). Nothing owned the *neutral* ramp, and archive#3140 is what that
 * gap produced: `.engine-chip__pill` shipped `--text-muted` on `--bg-tertiary`
 * at 10px and measured 4.38:1 dark / 4.33:1 light, under 1.4.3's 4.5:1 in both
 * themes (@kontourai/ui 1.17 later retinted the token: 4.51:1 / 4.77:1). It is the label that names the engine — "Claude Code", "Codex",
 * "Muse Code" — in session rows and chat attribution,
 * so it was simultaneously one of the most repeated strings in the product and
 * one of the least legible. Nothing failed, because nothing was looking.
 *
 * Two properties of this spec are deliberate and worth keeping:
 *
 * **It measures rules, not tokens.** A token matrix would have passed archive#3140
 * happily: `--text-muted` clears 4.5:1 on `--bg-primary` (5.16:1 dark then,
 * 5.31:1 from @kontourai/ui 1.17). The
 * defect only exists at the pairing — that token on *that* fill — so the probe
 * mounts the real shipped class and lets the cascade choose the colour.
 *
 * **Every probe carries an anti-inert guard.** A renamed or deleted class
 * leaves an unstyled element inheriting the host's `--text-primary`, which
 * measures beautifully and proves nothing. This repo has shipped that failure
 * five times, so each probe asserts it is painting a colour of its own before
 * it asserts a ratio.
 *
 * ## What the `.button--link` case pins, and why it is not a fix
 *
 * archive#3140 also reported `.button--link` at 3.25:1 in light. It does not
 * reproduce: that number belongs to Console Kit's `.theme-console` palette
 * (light `--k-brand` `#6c9400`), and Station deliberately applies no `.theme-*`
 * class — it is the host, not one product (`docs/strategy/kontour-integration-
 * surface.md`). Against the palette Station actually resolves, light
 * `--accent-primary` is `#0e7c64` and the rule measures 4.67:1 on the page and
 * 5.14:1 on panels and modals. It passes, so it was not repainted.
 *
 * It is pinned here anyway, because 4.67:1 is a 0.17 margin held by a vendor
 * token this repo does not own. If `--k-brand` moves — or if a `.theme-*`
 * class is ever applied to the shell — the link colour fails silently and
 * everywhere at once. That is precisely the change this spec should catch, and
 * catching it is worth more than the repaint would have been.
 */

const THEMES = ['light', 'dark'] as const;

// The Agents list now displays a route description. Mount the actual chip
// used in conversation attribution alongside Station's full style cascade.
let script = '';
let styles = '';
test.beforeAll(async () => {
  const bundle = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import './src-ui/src/index.css';
        import './src-ui/src/components/control-surfaces.css';
        import './src-ui/src/components/chat-start/StartComposer.css';
        import './src-ui/src/views/ScheduleView.css';
        import { createRoot } from 'react-dom/client';
        import { EngineChip } from './src-ui/src/components/badges/EngineChip';
        createRoot(document.getElementById('root')).render(
          <EngineChip engine={{ name: 'Station' }} />
        );
      `,
    },
    bundle: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    external: ['/fonts/*', '/favicon-*'],
    loader: { '.woff2': 'empty', '.woff': 'empty' },
    write: false,
    outdir: 'text-ramp-harness',
  });
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith('.js')) script = file.text;
    if (file.path.endsWith('.css')) styles = file.text;
  }
  expect(script).not.toBe('');
  expect(styles).not.toBe('');
});

function engineLabel(page: Page) {
  return page.getByText('Station', { exact: true });
}

/**
 * The opaque surfaces a text rule can land on. `--bg-elevated`, `--bg-hover`,
 * `--bg-active`, `--bg-selected` and `--bg-highlight` are the tinted and
 * interactive-state surfaces; they are the floor of the ramp and are included
 * only where the rule under test genuinely renders on one, so the spec cannot
 * be satisfied by surfaces the rule never meets or failed by ones it never
 * touches.
 */
const PANEL_BACKDROPS = [
  '--bg-primary',
  '--bg-secondary',
  '--bg-tertiary',
  '--bg-modal',
];

/**
 * Mount `className` inside a backdrop painted with `backdropToken`, beside an
 * unclassed sibling that inherits the host colour. The sibling is the control
 * the anti-inert guard compares against.
 */
async function mountProbe(
  page: import('@playwright/test').Page,
  className: string,
  backdropToken: string,
  text: string,
) {
  await page.evaluate(
    ({ className, backdropToken, text }) => {
      document.getElementById('ramp-probe-host')?.remove();
      const host = document.createElement('div');
      host.id = 'ramp-probe-host';
      host.style.cssText = `position:fixed;top:0;left:0;z-index:2147483647;padding:24px;background:var(${backdropToken});color:var(--text-primary)`;
      host.innerHTML = '<span data-testid="ramp-probe-control">Control</span>';
      const probe = document.createElement('span');
      probe.setAttribute('data-testid', 'ramp-probe');
      probe.className = className;
      probe.textContent = text;
      host.appendChild(probe);
      document.body.appendChild(host);
    },
    { className, backdropToken, text },
  );
  return {
    probe: page.getByTestId('ramp-probe'),
    control: page.getByTestId('ramp-probe-control'),
  };
}

test.describe('neutral text ramp contrast', () => {
  test.beforeEach(async ({ page }) => {
    await page.setContent('<!doctype html><div id="root"></div>');
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: script });
    await expect(engineLabel(page)).toBeVisible();
    // Colour and background transitions mean a reading taken on the frame
    // after a theme flip reports the previous theme's surface. Same instrument
    // as status-token-contrast.spec.ts.
    await page.addStyleTag({
      content: '*, *::before, *::after { transition: none !important; }',
    });
  });

  test.afterEach(async ({ page }) => {
    await page.evaluate(() =>
      document.getElementById('ramp-probe-host')?.remove(),
    );
  });

  test('engine label meets normal-text contrast on each backdrop in both themes', async ({
    page,
  }) => {
    const label = engineLabel(page);
    await expect(label).toBeVisible();
    const labelClasses = await label.evaluate((element) => element.className);
    for (const theme of THEMES) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value);
      }, theme);
      for (const backdrop of [...PANEL_BACKDROPS, '--bg-highlight']) {
        const { probe, control } = await mountProbe(
          page,
          labelClasses,
          backdrop,
          'Station',
        );
        const [probeColor, controlColor, fontSize] = await Promise.all([
          probe.evaluate((el) => getComputedStyle(el).color),
          control.evaluate((el) => getComputedStyle(el).color),
          probe.evaluate((el) => getComputedStyle(el).fontSize),
        ]);
        expect(
          probeColor,
          'The engine label supplies its own text colour',
        ).not.toBe(controlColor);
        expect(
          Number.parseFloat(fontSize),
          'The engine label is normal text under WCAG 1.4.3',
        ).toBeLessThan(18.66);

        expect(
          await contrastRatio(probe),
          `Engine label on ${backdrop} in ${theme} theme (WCAG 1.4.3, normal text at ${fontSize})`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test('engine label uses the host surface in both themes', async ({
    page,
  }) => {
    const label = engineLabel(page);
    await expect(label).toBeVisible();
    for (const theme of THEMES) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value);
      }, theme);
      expect(
        (await backgroundPaint(label)).alpha,
        `Engine label has no fill in the ${theme} theme`,
      ).toBe(0);
    }
  });

  /**
   * `.button--link` is every link-styled action in the app: "Edit agent",
   * "Enable", the picker's remedy links, the settings sections' inline
   * actions, the notifications page's filter reset. It paints no background of
   * its own, so the surface behind it is the measurement — see the docblock
   * above for why this pins a passing rule rather than fixing a failing one.
   *
   * The backdrops are the panel and page surfaces these buttons demonstrably
   * render on, including the new-chat picker's hovered/selected agent row,
   * which resolves to `--bg-secondary`.
   */
  test('.button--link meets normal-text contrast on the surfaces it renders on, both themes', async ({
    page,
  }) => {
    for (const theme of THEMES) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value);
      }, theme);
      for (const backdrop of PANEL_BACKDROPS) {
        const { probe, control } = await mountProbe(
          page,
          'button button--link',
          backdrop,
          'Edit agent',
        );
        const [probeColor, controlColor] = await Promise.all([
          probe.evaluate((el) => getComputedStyle(el).color),
          control.evaluate((el) => getComputedStyle(el).color),
        ]);
        expect(
          probeColor,
          '.button--link must set its own colour — got the inherited one, so the rule no longer matches',
        ).not.toBe(controlColor);

        expect(
          await contrastRatio(probe),
          `.button--link on ${backdrop} in ${theme} theme (WCAG 1.4.3, normal text)`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  /**
   * The ramp itself, one rung at a time, on the surfaces the ramp is used on.
   *
   * `--text-secondary` was a byte-identical alias of `--text-primary` in both
   * theme blocks until archive#3146 — the middle rung did not exist, and ~340
   * call sites saying "this text is subordinate" rendered at full strength.
   * `--text-tertiary` is now the rung the engine chip and the picker's
   * description line both sit on. Neither had a contrast floor anywhere.
   *
   * `--text-muted` is deliberately absent. It is the one rung that does NOT
   * clear 4.5:1 on the tinted surfaces (2.99:1 light on `--bg-highlight`), and
   * asserting it here would either fail honestly on surfaces it should not be
   * used on, or force the assertion down to a threshold that certifies
   * nothing. Its correct use is non-text and inactive chrome; archive#3140 is the
   * record of what happens when it carries content instead.
   */
  for (const token of [
    '--text-primary',
    '--text-secondary',
    '--text-tertiary',
  ]) {
    test(`${token} is legible as text on every panel surface, both themes`, async ({
      page,
    }) => {
      for (const theme of THEMES) {
        await page.evaluate((value) => {
          document.documentElement.setAttribute('data-theme', value);
        }, theme);
        for (const backdrop of PANEL_BACKDROPS) {
          await page.evaluate(
            ({ token, backdrop }) => {
              document.getElementById('ramp-probe-host')?.remove();
              const host = document.createElement('div');
              host.id = 'ramp-probe-host';
              host.style.cssText = `position:fixed;top:0;left:0;z-index:2147483647;padding:24px;background:var(${backdrop});color:magenta`;
              const probe = document.createElement('span');
              probe.setAttribute('data-testid', 'ramp-probe');
              probe.style.color = `var(${token})`;
              probe.textContent = 'Sample';
              host.appendChild(probe);
              document.body.appendChild(host);
            },
            { token, backdrop },
          );
          const probe = page.getByTestId('ramp-probe');
          // An undefined token leaves `color` inheriting the host's magenta;
          // the ratio would still be plausible and entirely meaningless.
          expect(
            await probe.evaluate((el) => getComputedStyle(el).color),
            `${token} must resolve to a colour of its own in ${theme} theme`,
          ).not.toBe('rgb(255, 0, 255)');

          expect(
            await contrastRatio(probe),
            `${token} on ${backdrop} in ${theme} theme (WCAG 1.4.3, normal text)`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

  /**
   * archive#3050's contrast half. Five stylesheets referenced `--color-warning`,
   * which was defined in no theme root, so each rendered a hardcoded amber —
   * `#f59e0b` is ~2.2:1 on a light surface, and `.settings__field-warning`
   * renders it at 11px. They now reference `--warning-text`, which is themed
   * and measured; this asserts the token they moved to actually carries text
   * on the surfaces those rules land on.
   *
   * The "is this name real?" half is gated at source level instead, by
   * `src-ui/src/__tests__/undefined-css-custom-properties.test.ts`.
   * It has to be: a foreground whose token does not resolve inherits body copy
   * and measures beautifully, so no ratio assertion can see it.
   */
  for (const token of ['--warning-text', '--success-text']) {
    test(`${token} carries text on every panel surface, both themes`, async ({
      page,
    }) => {
      for (const theme of THEMES) {
        await page.evaluate((value) => {
          document.documentElement.setAttribute('data-theme', value);
        }, theme);
        for (const backdrop of PANEL_BACKDROPS) {
          await page.evaluate(
            ({ token, backdrop }) => {
              document.getElementById('ramp-probe-host')?.remove();
              const host = document.createElement('div');
              host.id = 'ramp-probe-host';
              host.style.cssText = `position:fixed;top:0;left:0;z-index:2147483647;padding:24px;background:var(${backdrop});color:magenta`;
              const probe = document.createElement('span');
              probe.setAttribute('data-testid', 'ramp-probe');
              probe.style.color = `var(${token})`;
              probe.textContent = 'Sample';
              host.appendChild(probe);
              document.body.appendChild(host);
            },
            { token, backdrop },
          );
          const probe = page.getByTestId('ramp-probe');
          expect(
            await probe.evaluate((el) => getComputedStyle(el).color),
            `${token} must resolve to a colour of its own in ${theme} theme`,
          ).not.toBe('rgb(255, 0, 255)');

          expect(
            await contrastRatio(probe),
            `${token} on ${backdrop} in ${theme} theme (WCAG 1.4.3, normal text)`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

  /**
   * A field with no placeholder rule paints the browser's fixed grey, which
   * ignores the theme. The shared `::placeholder` rule covers those fields.
   * Opacity is asserted because the contrast helper reads colour only.
   */
  for (const field of [
    {
      name: 'Station switcher',
      wrapper: '',
      input: 'station-switcher__filter',
    },
    {
      name: 'Project picker',
      wrapper: '',
      input: 'new-chat-modal__search start-menu__search',
    },
    { name: 'Schedule form', wrapper: 'schedule__field', input: '' },
    { name: 'Unstyled field', wrapper: '', input: '' },
  ]) {
    test(`${field.name} placeholder is legible on every panel surface, both themes`, async ({
      page,
    }) => {
      for (const theme of THEMES) {
        await page.evaluate((value) => {
          document.documentElement.setAttribute('data-theme', value);
        }, theme);
        for (const backdrop of PANEL_BACKDROPS) {
          await page.evaluate(
            ({ field, backdrop }) => {
              document.getElementById('ramp-probe-host')?.remove();
              const host = document.createElement('div');
              host.id = 'ramp-probe-host';
              host.style.cssText = `position:fixed;top:0;left:0;z-index:2147483647;padding:24px;background:var(${backdrop})`;
              const wrapper = document.createElement('div');
              wrapper.className = field.wrapper;
              const input = document.createElement('input');
              input.className = field.input;
              input.placeholder = 'Filter';
              input.setAttribute('data-testid', 'ramp-probe');
              // Unstyled fields get the surface, not the browser's own fill.
              if (!field.input && !field.wrapper)
                input.style.background = 'transparent';
              wrapper.appendChild(input);
              host.appendChild(wrapper);
              document.body.appendChild(host);
            },
            { field, backdrop },
          );
          const probe = page.getByTestId('ramp-probe');
          expect(
            await probe.evaluate(
              (el) => getComputedStyle(el, '::placeholder').opacity,
            ),
            `${field.name} placeholder is not faded`,
          ).toBe('1');
          expect(
            await contrastRatio(probe, { pseudo: '::placeholder' }),
            `${field.name} placeholder on ${backdrop} in ${theme} theme (WCAG 1.4.3, normal text)`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});
