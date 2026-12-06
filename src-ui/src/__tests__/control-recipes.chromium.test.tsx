/**
 * @vitest-environment jsdom
 *
 * The shared controls, measured in a real engine on the shipped cascade: the
 * select trigger, the segmented control, the switch and the navigation row.
 * Each reads the role tokens, so the accent appears only where it has a job:
 * a switch that is on, never a segmented thumb; a row that is selected is a
 * soft fill, and a project whose own view is current is not highlighted.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../index.css',
  '../components/Segmented.css',
  '../components/Toggle.css',
  '../components/NavRow.css',
  '../components/Count.css',
  '../components/editor-controls.css',
  '../components/project-sidebar/ProjectSidebar.css',
  '../components/ComposerChoice.css',
  '../components/control-surfaces.css',
  '../views/page-layout.css',
  '../views/ScheduleView.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const MARKUP = `
<div id="host" style="padding: 24px; background: var(--st-canvas)">
  <button class="choice-trigger" id="select"><span>Model</span></button>
  <button class="choice-trigger choice-trigger--chip" id="chip"><span>Agent</span></button>
  <div class="segmented" id="seg" role="radiogroup">
    <button class="segmented__option" role="radio" aria-checked="false" id="seg-off">Wide</button>
    <button class="segmented__option" role="radio" aria-checked="true" id="seg-on">Full</button>
  </div>
  <button class="station-toggle station-toggle--md" role="switch" aria-checked="false" id="sw-off"><span class="station-toggle__thumb"></span></button>
  <button class="station-toggle station-toggle--md station-toggle--on" role="switch" aria-checked="true" id="sw-on"><span class="station-toggle__thumb"></span></button>
  <nav style="width: 216px">
    <a href="/a" class="nav-row" id="nav-plain"><svg width="16" height="16"></svg><span class="nav-row__label">Agents</span></a>
    <a href="/b" class="nav-row" id="nav-current" aria-current="page"><svg width="16" height="16"></svg><span class="nav-row__label">Skills</span><span class="count-pill count-pill--quiet nav-row__count">26</span></a>
    <div class="sidebar__project-row"><div class="sidebar__project-row-main">
      <button class="sidebar__project-btn sidebar__project-btn--active" id="parent">Project</button>
    </div></div>
  </nav>
  <input class="editor-input" id="field" value="Audit Alpha" />
  <input class="editor-input" id="field-bad" value="Audit Alpha" aria-invalid="true" />
  <span id="danger" style="color: var(--st-danger)">danger</span>
  <div class="page__tabs" id="tabs">
    <button class="page__tab" id="tab-off">Skills</button>
    <button class="page__tab page__tab--active" id="tab-on">Commands <span class="page__tab-count">3</span></button>
  </div>
  <select id="native"><option>One</option><option>Two</option></select>
  <select class="editor-select" id="editor-select"><option>One</option></select>
  <div class="composer-choices">
    <button class="choice-trigger choice-trigger--chip composer-choice" id="chip-caption" aria-label="Agent: Claude Code"><span class="chat-input__chip-stack" aria-hidden="true"><span class="chat-input__chip-caption">Agent</span> <span class="composer-choice__value">Claude Code</span></span><svg class="choice-caret" width="14" height="14"></svg></button>
  </div>
  <div class="station-dialog" id="dialog">
    <fieldset class="segmented schedule-mode-editor__tabs" id="sched">
      <button class="segmented__option schedule-mode-editor__tab" aria-pressed="false" id="sched-off">Calendar</button>
      <button class="segmented__option schedule-mode-editor__tab" aria-pressed="true" id="sched-on">Exact interval</button>
      <button class="segmented__option schedule-mode-editor__tab" aria-pressed="false">One time</button>
    </fieldset>
  </div>
  <span id="text" style="color: var(--st-text)">text</span>
  <span id="accent" style="color: var(--st-accent)">accent</span>
  <span id="surface" style="color: var(--st-surface)">surface</span>
</div>`;

describe.skipIf(!chromiumAvailable)(
  'the shared controls in a real engine',
  () => {
    test.each(['light', 'dark'] as const)(
      'the accent is a switch that is on and nothing else here, and every control is on the control height (%s)',
      async (theme) => {
        assertNoImportsSurvive(CSS);
        const browser = await chromium.launch();
        try {
          const page = await (
            await browser.newContext({ viewport: { width: 800, height: 600 } })
          ).newPage();
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
          );
          const m = await page.evaluate(() => {
            const get = (selector: string) =>
              getComputedStyle(document.querySelector(selector) as Element);
            const box = (selector: string) =>
              (
                document.querySelector(selector) as Element
              ).getBoundingClientRect().height;
            const px = (value: string) => Number.parseFloat(value);
            return {
              accent: get('#accent').color,
              surface: get('#surface').color,
              selectHeight: box('#select'),
              selectRadius: px(get('#select').borderTopLeftRadius),
              selectBorder: get('#select').borderTopColor,
              chipHeight: box('#chip'),
              segThumb: get('#seg-on').backgroundColor,
              segOffBg: get('#seg-off').backgroundColor,
              segTrack: get('#seg').backgroundColor,
              segShadow: get('#seg-on').boxShadow,
              swOn: get('#sw-on').backgroundColor,
              swOff: get('#sw-off').backgroundColor,
              navHeight: box('#nav-plain'),
              navIcon: (
                document.querySelector('#nav-plain svg') as Element
              ).getBoundingClientRect().width,
              navWeight: get('#nav-plain').fontWeight,
              navSelectedWeight: get('#nav-current').fontWeight,
              navSelectedBg: get('#nav-current').backgroundColor,
              navPlainBg: get('#nav-plain').backgroundColor,
              parentBg: get('#parent').backgroundColor,
              parentWeight: get('#parent').fontWeight,
              fieldBorder: get('#field').borderTopColor,
              fieldBadBorder: get('#field-bad').borderTopColor,
              fieldHeight: box('#field'),
              danger: get('#danger').color,
              controlH: Number.parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue(
                  '--st-control-h',
                ),
              ),
            };
          });
          // A fixable blocking error is the danger tone on the field's border,
          // for every form that uses the shared field style.
          expect(m.fieldBadBorder).toBe(m.danger);
          expect(m.fieldBorder).not.toBe(m.danger);
          expect(m.fieldHeight).toBeGreaterThanOrEqual(m.controlH);
          // Select trigger: the control height, the 6px radius, a strong line.
          expect(m.selectHeight).toBe(m.controlH);
          expect(m.selectRadius).toBe(6);
          expect(m.selectBorder).not.toBe('rgba(0, 0, 0, 0)');
          // Picker chip: 28px with its own line.
          expect(m.chipHeight).toBe(28);
          // Segmented: a sunken track and a surface thumb, never the accent.
          expect(m.segThumb).not.toBe(m.accent);
          expect(m.segThumb).not.toBe(m.segOffBg);
          expect(m.segTrack).not.toBe('rgba(0, 0, 0, 0)');
          expect(m.segShadow).not.toBe('none');
          // Switch: the accent only when on.
          expect(m.swOn).toBe(m.accent);
          expect(m.swOff).not.toBe(m.accent);
          // NavRow: 32px, a 16px icon, 400 weight and 500 when selected, a
          // soft fill for the selected row only.
          expect(m.navHeight).toBe(32);
          expect(m.navIcon).toBe(16);
          expect(m.navWeight).toBe('400');
          expect(m.navSelectedWeight).toBe('500');
          expect(m.navSelectedBg).not.toBe('rgba(0, 0, 0, 0)');
          expect(m.navSelectedBg).not.toBe(m.accent);
          expect(m.navPlainBg).toBe('rgba(0, 0, 0, 0)');
          // A project whose own view is current is not highlighted (it has no
          // aria-current): no fill, only the medium weight.
          expect(m.parentBg).toBe('rgba(0, 0, 0, 0)');
          expect(m.parentWeight).toBe('500');
        } finally {
          await browser.close();
        }
      },
      60_000,
    );

    async function measureControls(theme: 'light' | 'dark') {
      assertNoImportsSurvive(CSS);
      const browser = await chromium.launch();
      try {
        const page = await (
          await browser.newContext({ viewport: { width: 1000, height: 700 } })
        ).newPage();
        await page.setContent(
          `<!doctype html><html data-theme="${theme}"><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
        );
        return await page.evaluate(() => {
          const get = (selector: string) =>
            getComputedStyle(document.querySelector(selector) as Element);
          const box = (selector: string) =>
            (
              document.querySelector(selector) as Element
            ).getBoundingClientRect();
          const lum = (rgb: string) => {
            const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).map(Number);
            const f = (c: number) => {
              const v = (c ?? 0) / 255;
              return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          return {
            accent: get('#accent').color,
            tabOnBg: get('#tab-on').backgroundColor,
            tabOnBorder: get('#tab-on').borderBottomColor,
            tabOnBorderWidth: get('#tab-on').borderBottomWidth,
            tabOffBorder: get('#tab-off').borderBottomColor,
            tabOffBg: get('#tab-off').backgroundColor,
            tabOnColor: get('#tab-on').color,
            tabOffColor: get('#tab-off').color,
            text: get('#text').color,
            tabsBorder: get('#tabs').borderBottomWidth,
            nativeAppearance: get('#native').appearance,
            nativeHeight: box('#native').height,
            nativeImage: get('#native').backgroundImage,
            editorAppearance: get('#editor-select').appearance,
            editorImage: get('#editor-select').backgroundImage,
            chipHeight: box('#chip-caption').height,
            captionWidth: box('#chip-caption .chat-input__chip-caption').width,
            chipName: document
              .querySelector('#chip-caption')
              ?.getAttribute('aria-label'),
            schedThumb: lum(get('#sched-on').backgroundColor),
            schedTrack: lum(get('#sched').backgroundColor),
            dialogBg: get('#dialog').backgroundColor,
            controlH: Number.parseFloat(
              getComputedStyle(document.documentElement).getPropertyValue(
                '--st-control-h',
              ),
            ),
          };
        });
      } finally {
        await browser.close();
      }
    }
    type Measured = Awaited<ReturnType<typeof measureControls>>;

    // One test per control, so a break in one is named by that control and no
    // earlier assertion hides the others.
    const CONTROLS: Record<string, (m: Measured) => void> = {
      'a tab is an underline: no fill, the current one an accent line': (m) => {
        expect(m.tabOnBg).toBe('rgba(0, 0, 0, 0)');
        expect(m.tabOffBg).toBe('rgba(0, 0, 0, 0)');
        expect(m.tabOnBorderWidth).toBe('2px');
        expect(m.tabOnBorder).toBe(m.accent);
        expect(m.tabOffBorder).toBe('rgba(0, 0, 0, 0)');
        expect(m.tabOnColor).toBe(m.text);
        expect(m.tabOffColor).not.toBe(m.text);
        expect(m.tabsBorder).toBe('1px');
      },
      'a select is one look: no OS chrome, a drawn chevron, the control height':
        (m) => {
          expect(m.nativeAppearance).toBe('none');
          expect(m.nativeImage).toContain('url(');
          expect(m.nativeHeight).toBe(m.controlH);
          expect(m.editorAppearance).toBe('none');
          expect(m.editorImage).toContain('url(');
        },
      'the picker chip is one line: 28px, the caption not drawn but still in the name':
        (m) => {
          expect(m.chipHeight).toBe(28);
          expect(m.captionWidth).toBe(1);
          expect(m.chipName).toBe('Agent: Claude Code');
        },
      'the selected schedule mode is lighter than its track inside a dialog': (
        m,
      ) => {
        expect(m.schedThumb).toBeGreaterThan(m.schedTrack);
        expect(m.dialogBg).not.toBe('rgba(0, 0, 0, 0)');
      },
    };
    for (const [name, check] of Object.entries(CONTROLS)) {
      test.each(['light', 'dark'] as const)(
        `${name} (%s)`,
        async (theme) => {
          check(await measureControls(theme));
        },
        60_000,
      );
    }

    test('a touch screen keeps the 44px floor on a nav row, a tab, a menu item, a select and the picker chip', async () => {
      assertNoImportsSurvive(CSS);
      const browser = await chromium.launch();
      try {
        const page = await (
          await browser.newContext({
            viewport: { width: 390, height: 844 },
            hasTouch: true,
            isMobile: true,
          })
        ).newPage();
        await page.setContent(
          `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width"><style>${CSS}</style></head><body>${MARKUP}<div class="menu-surface"><button class="menu-row" id="menu-item">Rename</button></div></body></html>`,
        );
        const m = await page.evaluate(() => {
          const h = (selector: string) =>
            (
              document.querySelector(selector) as Element
            ).getBoundingClientRect().height;
          return {
            floor: getComputedStyle(document.documentElement)
              .getPropertyValue('--touch-target-min')
              .trim(),
            nav: h('#nav-plain'),
            tab: h('#tab-off'),
            menuItem: h('#menu-item'),
            select: h('#native'),
            chip: h('#chip-caption'),
          };
        });
        expect(m.floor).toBe('44px');
        expect(m.nav).toBe(44);
        expect(m.tab).toBeGreaterThanOrEqual(44);
        expect(m.menuItem).toBeGreaterThanOrEqual(44);
        expect(m.select).toBeGreaterThanOrEqual(44);
        expect(m.chip).toBeGreaterThanOrEqual(44);
      } finally {
        await browser.close();
      }
    }, 60_000);
  },
);
