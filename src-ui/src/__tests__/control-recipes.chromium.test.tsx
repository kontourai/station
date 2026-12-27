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
import { Select } from '@kontourai/ui/react';
import { chromium } from '@playwright/test';
import { render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { paintLuminance } from '../../../tests/helpers/color-contrast';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

import { ComposerRunControl } from '../components/ComposerRunControl';
import { AgentIcon } from '../components/icons/AgentIcon';
import { ArrowDownGlyph } from '../components/icons/Glyph';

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
  '../components/ComposerRunControl.css',
  '../components/icons/BrandIcon.css',
  '../components/ActionOverflowMenu.css',
  '../components/chat-start/StartComposer.css',
  '../components/voice/VoiceOrb.css',
  '../components/control-surfaces.css',
  '../views/page-layout.css',
  '../views/HomeView.css',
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
  <div class="select" id="kit-wrap" style="width: 200px"><select class="control control--select" id="kit-select"><option>One</option></select><span class="select__chevron" id="kit-chevron" aria-hidden="true"></span></div>
  <svg class="choice-caret" id="caret" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 5.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8"></path></svg>
  <span id="faint" style="color: var(--st-text-faint)">faint</span>
  <div class="schedule__field"><input id="sched-input" value="Daily briefing" /><textarea id="sched-text">x</textarea><select id="sched-select"><option>Its own chat</option></select></div>
  <div class="schedule__field"><div class="cron-editor__fields"><label class="cron-editor__field"><input id="cron-value" value="0" /><span class="cron-editor__label" id="cron-label">minute</span></label></div></div>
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
          // Under the mouse only the words darken, or two would look chosen.
          const fill = (selector: string) =>
            page
              .locator(selector)
              .evaluate((option) => getComputedStyle(option).backgroundColor);
          for (const option of ['#seg-off', '#sched-off']) {
            await page.hover(option);
            expect(await fill(option)).toBe('rgba(0, 0, 0, 0)');
          }
          await page.hover('#seg-on');
          expect(await fill('#seg-on')).toBe(m.segThumb);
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

    async function measureControls(theme: 'light' | 'dark', forced = false) {
      assertNoImportsSurvive(CSS);
      const browser = await chromium.launch();
      try {
        const page = await (
          await browser.newContext({ viewport: { width: 1000, height: 700 } })
        ).newPage();
        if (forced) await page.emulateMedia({ forcedColors: 'active' });
        await page.setContent(
          `<!doctype html><html data-theme="${theme}"><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
        );
        // The shared helper composites the real paint and converts oklab() and
        // color(srgb) fills, which a computed string parsed as 8-bit RGB does not.
        const schedThumb = await paintLuminance(page.locator('#sched-on'));
        const schedTrack = await paintLuminance(page.locator('#sched'));
        const measured = await page.evaluate(() => {
          const get = (selector: string) =>
            getComputedStyle(document.querySelector(selector) as Element);
          const box = (selector: string) =>
            (
              document.querySelector(selector) as Element
            ).getBoundingClientRect();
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
            dialogBg: get('#dialog').backgroundColor,
            faint: get('#faint').color,
            uiFont: get('#text').fontFamily,
            fieldFont: get('#sched-input').fontFamily,
            textareaFont: get('#sched-text').fontFamily,
            selectFont: get('#sched-select').fontFamily,
            cronFont: get('#cron-value').fontFamily,
            cronLabelFont: get('#cron-label').fontFamily,
            kitBorderRight: get('#kit-chevron').borderRightColor,
            kitBorderBottom: get('#kit-chevron').borderBottomColor,
            kitBorderWidth: get('#kit-chevron').borderRightWidth,
            // The V a rotated box draws is its lower half: its centre is a
            // quarter of the rotated box's height below the box's top plus
            // half, i.e. at top + 0.75 * height.
            kitVCentre:
              box('#kit-chevron').top + box('#kit-chevron').height * 0.75,
            kitSelectCentre:
              box('#kit-select').top + box('#kit-select').height / 2,
            kitVWidth: box('#kit-chevron').width,
            caretVWidth:
              (
                document.querySelector('#caret path') as SVGGraphicsElement
              ).getBoundingClientRect().width +
              (1.8 * box('#caret').width) / 16,
            appearanceKit: get('#kit-select').appearance,
            controlH: Number.parseFloat(
              getComputedStyle(document.documentElement).getPropertyValue(
                '--st-control-h',
              ),
            ),
          };
        });
        return { ...measured, schedThumb, schedTrack };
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
      'the kit Select draws the same caret: the faint ink, about 10 wide, centred on the control':
        (m) => {
          expect(m.kitBorderRight).toBe(m.faint);
          expect(m.kitBorderBottom).toBe(m.faint);
          // 1.5px in the rule; Chromium snaps a border to whole device pixels.
          expect(Number.parseFloat(m.kitBorderWidth)).toBeGreaterThanOrEqual(1);
          expect(Number.parseFloat(m.kitBorderWidth)).toBeLessThanOrEqual(2);
          // As wide as the shared caret's drawn V, within a pixel.
          expect(Math.abs(m.kitVWidth - m.caretVWidth)).toBeLessThanOrEqual(1);
          // The V, not its box, sits on the control's centre line.
          expect(
            Math.abs(m.kitVCentre - m.kitSelectCentre),
          ).toBeLessThanOrEqual(1);
        },
      'the picker chip is one line: 28px, the caption not drawn but still in the name':
        (m) => {
          expect(m.chipHeight).toBe(28);
          expect(m.captionWidth).toBe(1);
          expect(m.chipName).toBe('Agent: Claude Code');
        },
      'schedule form fields are in the UI font, and mono stays in the cron fields':
        (m) => {
          expect(m.fieldFont).toBe(m.uiFont);
          expect(m.textareaFont).toBe(m.uiFont);
          expect(m.selectFont).toBe(m.uiFont);
          expect(m.cronFont).not.toBe(m.uiFont);
          expect(m.cronFont).toMatch(/mono/i);
          expect(m.cronLabelFont).toBe(m.uiFont);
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

    // Forced colours hand a native select back to the system: its own arrow
    // shows, so neither of the shell's drawn chevrons (the dark SVG, nor the
    // light one under `:root[data-theme="light"]`) may remain beside it.
    // The sheet every page loads, without a page's own: a chat has no
    // page-layout.css, and the reset used to live there.
    test.each(['light', 'dark'] as const)(
      'a plain select is the system one in forced colours with the start-up styles alone (%s)',
      async (theme) => {
        const css = resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        );
        assertNoImportsSurvive(css);
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><style>${css}</style></head><body><select id="plain"><option>One</option></select></body></html>`,
          );
          const read = () =>
            page.$eval('#plain', (select) => {
              const style = getComputedStyle(select);
              return {
                appearance: style.appearance,
                drawnArrow: style.backgroundImage !== 'none',
              };
            });
          expect(await read()).toEqual({
            appearance: 'none',
            drawnArrow: true,
          });
          await page.emulateMedia({ forcedColors: 'active' });
          expect(await read()).toEqual({
            appearance: 'auto',
            drawnArrow: false,
          });
        } finally {
          await browser.close();
        }
      },
      60_000,
    );

    test.each(['light', 'dark'] as const)(
      'under forced colours a native select is the system control with no drawn chevron (%s)',
      async (theme) => {
        const m = await measureControls(theme, true);
        expect(m.nativeAppearance).toBe('auto');
        expect(m.nativeImage).toBe('none');
        expect(m.editorAppearance).toBe('auto');
        expect(m.editorImage).toBe('none');
      },
      60_000,
    );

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

// Workspace sits on the location line under the box, so the toolbar is the
// tools, Agent & model and the start actions.
describe.skipIf(!chromiumAvailable)(
  'Workspace beside a narrow New chat toolbar',
  () => {
    test.each([
      ['right dock', 1440, 392, 'Start', false, false],
      ['right dock with sign-in', 1440, 392, 'Sign in and start', false, false],
      ['bottom dock', 1024, 508, 'Start', false, false],
      ['bottom dock with wide Workspace', 1024, 508, 'Start', false, false],
      ['Home', 390, 358, 'Start', true, false],
      ['phone New chat with More', 390, 358, 'Start', true, false],
      ['right dock with More', 1440, 392, 'Start', true, false],
      ['right dock with both actions', 1440, 392, 'Start', true, true],
      ['bottom dock with More', 1024, 508, 'Start', true, false],
      ['bottom dock with another', 1024, 508, 'Start', false, true],
      ['bottom dock with both actions', 1024, 508, 'Start', true, true],
    ] as const)(
      '%s keeps Workspace, Agent & model, and Attach visible',
      async (surface, viewportWidth, composerWidth, startLabel, more, another) => {
        assertNoImportsSurvive(CSS);
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({
            viewport: { width: viewportWidth, height: 900 },
          });
          // StartComposer's workspace picker: its words and caret under the
          // select that fills it.
          const select = renderToStaticMarkup(
            <span className="choice-trigger start-composer__workspace">
              <span aria-hidden="true">The folder</span>
              <ArrowDownGlyph className="choice-caret" />
              <Select aria-label="Workspace">
                <option>The folder</option>
                <option>Separate copy</option>
              </Select>
            </span>,
          );
          const runControl = render(
            <ComposerRunControl
              label="Claude Code · Default (recommended)"
              modelLabel="Default (recommended)"
              icon={
                <AgentIcon
                  agent={{ name: 'Claude Code', engineId: 'claude-code' }}
                  size="small"
                />
              }
            >
              {null}
            </ComposerRunControl>,
          );
          const chipMarkup =
            runControl.getByTestId('run-setup-trigger').outerHTML;
          runControl.unmount();
          // The draft is a size container. It needs a dock height to paint its children.
          await page.setContent(`<!doctype html><html data-theme="light"><head><style>${CSS}</style></head>
        <body><main style="height:380px" class="${surface === 'Home' ? 'home-view__start' : 'new-chat-modal'}"><form class="start-composer ${surface === 'Home' ? 'start-composer--first-run' : 'start-composer--draft'}" style="width:${composerWidth}px;padding-inline:16px;box-sizing:border-box">
          <div class="start-composer__box">
            <div class="start-composer__bar"><div class="start-composer__actions">
              <span class="start-composer__tools">
                <button type="button" class="start-composer__tool" aria-label="Attach files">+</button>
                <button type="button" class="voice-orb" aria-label="Dictate message">◉</button>
                ${more ? '<button type="button" class="action-overflow__trigger start-composer__more" aria-label="More start options">…</button>' : ''}
              </span>
              ${surface === 'Home' ? '' : '<div class="start-composer__run">'}
              <fieldset class="composer-choices start-composer__chips">
                ${chipMarkup}
              </fieldset>
              ${another ? '<button type="button" class="button button--secondary">Send and start another</button>' : ''}
              <button type="submit" class="button button--primary start-composer__start">${startLabel}</button>
              ${surface === 'Home' ? '' : '</div>'}
            </div></div>
          <div class="attached-notice attached-notice--line start-composer__edge"><div class="attached-notice__rest">
          <div class="start-composer__location">
            <button type="button" class="choice-trigger start-composer__station">Runs on this Station</button>
            ${select}
            <span class="start-composer__folder">Runs in kontourai/station</span>
          </div></div></div>
          </div>
        </form></main></body></html>`);
          const workspace = page.getByRole('combobox', { name: 'Workspace' });
          // Exercise wider fallback metrics even on hosts with a narrow system font.
          const wideWorkspace = surface === 'bottom dock with wide Workspace';
          if (wideWorkspace) {
            await workspace.evaluate((select) => {
              select.closest<HTMLElement>(
                '.start-composer__workspace',
              )!.style.minInlineSize = '160px';
            });
          }
          for (const label of ['The folder', 'Separate copy']) {
            await workspace.selectOption({ label });
            const measurement = await workspace.evaluate(
              (select: HTMLSelectElement) => {
                // The picker shows the choice; the select over it is
                // see-through.
                const picker = select.closest('.start-composer__workspace')!;
                const words = picker.querySelector('span')!;
                const rect = picker.getBoundingClientRect();
                const form = select.closest('form')!;
                const actions = form.querySelector('.start-composer__actions')!;
                const toolbar = actions.getBoundingClientRect();
                const elements = form.querySelectorAll('button, select');
                const controls = Array.from(elements, (control) =>
                  control.getBoundingClientRect(),
                );
                const reachable = controls.every(({ x, y, width, height }, i) =>
                  elements[i].contains(
                    document.elementFromPoint(x + width / 2, y + height / 2),
                  ),
                );
                const overlaps = controls.some((a, i) =>
                  controls
                    .slice(i + 1)
                    .some(
                      (b) =>
                        a.left < b.right &&
                        b.left < a.right &&
                        a.top < b.bottom &&
                        b.top < a.bottom,
                    ),
                );
                // The box's padding and border inset the toolbar from the
                // location line, which starts at the composer's own edge.
                const formStyle = getComputedStyle(form);
                const edges = form.getBoundingClientRect();
                const left = edges.left + parseFloat(formStyle.paddingLeft);
                const right = edges.right - parseFloat(formStyle.paddingRight);
                const horizontalOverflow = Math.max(
                  0,
                  ...controls.map((control) =>
                    Math.max(left - control.left, control.right - right),
                  ),
                );
                const tools = actions
                  .querySelector('.start-composer__tools')!
                  .getBoundingClientRect();
                const location = form
                  .querySelector('.start-composer__location')!
                  .getBoundingClientRect();
                const model = actions
                  .querySelector('.composer-run-control__model')!
                  .getBoundingClientRect();
                const chip = actions
                  .querySelector('.composer-run-control')!
                  .getBoundingClientRect();
                const marks = actions
                  .querySelector('.composer-run-control__marks')!
                  .getBoundingClientRect();
                const caret = actions
                  .querySelector('.composer-run-control .choice-caret')!
                  .getBoundingClientRect();
                return {
                  workspaceWidth: rect.width,
                  workspaceHeight: rect.height,
                  modelWidth: model.width,
                  // After the name where there is one, after the marks
                  // where there is not.
                  caretInside:
                    caret.width > 0 &&
                    (model.width === 0 || caret.left >= model.right) &&
                    caret.left >= marks.right &&
                    caret.right <= chip.right,
                  textSpace: words.clientWidth,
                  textWidth: words.scrollWidth,
                  overlaps,
                  reachable,
                  horizontalOverflow,
                  toolbarHeight: toolbar.height,
                  toolsHeight: tools.height,
                  workspaceOnLocationLine:
                    rect.top >= location.top && rect.bottom <= location.bottom,
                };
              },
            );
            expect(measurement.textSpace).toBeGreaterThanOrEqual(
              measurement.textWidth,
            );
            expect(measurement.workspaceHeight).toBeGreaterThanOrEqual(28);
            expect(measurement.workspaceWidth).toBeGreaterThanOrEqual(
              // A full press target; the words' own width is checked above.
              wideWorkspace ? 160 : 44,
            );
            // Agent & model gives its width up before the toolbar takes a
            // row: the name is readable, or the control is its marks and
            // caret alone.
            expect(
              measurement.modelWidth === 0 || measurement.modelWidth >= 44,
            ).toBe(true);
            expect(measurement.caretInside).toBe(true);
            expect(measurement.overlaps).toBe(false);
            expect(measurement.reachable).toBe(true);
            expect(measurement.horizontalOverflow).toBe(0);
            expect(measurement.workspaceOnLocationLine).toBe(true);
            // The tools are one line on every surface but first-run Home's
            // stack, and so is the toolbar: only a second start action,
            // which keeps its words, can move the start actions to a second
            // row.
            if (surface !== 'Home') {
              expect(measurement.toolsHeight).toBe(44);
              if (another)
                // Two rows at most; a second start action's label may wrap
                // inside its button in a narrow dock.
                expect(measurement.toolbarHeight).toBeLessThanOrEqual(120);
              else expect(measurement.toolbarHeight).toBe(44);
            }
            expect(
              await page
                .getByRole('button', { name: 'Attach files' })
                .boundingBox(),
            ).toMatchObject({ width: 44, height: 44 });
          }
        } finally {
          await browser.close();
        }
      },
    );
  },
);
