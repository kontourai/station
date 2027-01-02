/**
 * @vitest-environment jsdom
 *
 * The overlay surface, measured in a real engine on the whole shipped cascade
 * (every stylesheet under src-ui/src, imports resolved), so a feature-specific
 * skin that repaints its own panel cannot hide behind a selector list:
 *
 * - a menu is the overlay panel (`--st-overlay`: the panel in light, the raised
 *   panel in dark), with the line, the card radius and the one elevation; its
 *   item is 30px and a destructive item is in danger ink;
 * - every panel class a component hands to a dialog surface
 *   (`panelClassName="…"`, found by reading the sources) computes the same
 *   background, line, radius and shadow as the menu. Destructive confirmations
 *   use the danger line and a filled confirmation button.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const SRC = resolve(import.meta.dirname, '..');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      walk(path, out);
    } else out.push(path);
  }
  return out;
}

const SOURCES = walk(SRC);
// `tailwind.css` imports the framework's own layers from node_modules, which
// the cascade fixture does not resolve; it is not part of the Station cascade.
const CSS = SOURCES.filter(
  (file) => file.endsWith('.css') && !file.endsWith('tailwind.css'),
)
  .map((file) => resolveCssImports(file))
  .join('\n');

/**
 * Every `panelClassName` a source hands to a dialog surface, with whether the
 * file draws it inside the shared `Dialog` (which adds `station-dialog`).
 */
function discoverPanels(): Array<{ classes: string; dialog: boolean }> {
  const found = new Map<string, boolean>();
  for (const file of SOURCES.filter((f) => f.endsWith('.tsx'))) {
    const text = readFileSync(file, 'utf8');
    const dialog = /<(?:Dialog|ConfirmModal)\b/.test(text);
    for (const match of text.matchAll(
      /panelClassName=(?:"([^"]+)"|\{`([^`$]+)`\})/g,
    )) {
      const classes = (match[1] ?? match[2] ?? '').trim();
      if (!classes || classes.includes('{')) continue;
      found.set(classes, (found.get(classes) ?? false) || dialog);
    }
  }
  return [...found].map(([classes, dialog]) => ({ classes, dialog }));
}

// Panels that are not an overlay surface of the recipe, with the reason.
const NOT_A_SURFACE: Readonly<Record<string, string>> = {
  'composer-popover-panel session-model-picker-frame':
    'a frame around SessionModelPicker, which paints the surface itself',
  'composer-popover-panel chat-input__model-popover-panel':
    'the same frame, opted out in control-surfaces.css so the picker is not ringed twice',
  'project-page__modal':
    'delivery-owned (ProjectPage.css): handed to the delivery lane with the project page',
  'update-journey':
    'a full-screen frame around StationPreparingSurface, which paints the launch screen itself',
};

// Panels that are overlays but depart from the recipe in named properties only.
// Every other property is still asserted for them.
const PARTIAL: Readonly<Record<string, { skip: string[]; why: string }>> = {
  'float-over-chat__browser-dialog': {
    skip: ['line', 'radius', 'shadow'],
    why: 'a full-screen phone page: no edge, radius or shadow, because it has no edge to float from. Its fill is asserted.',
  },
};

// Surfaces that are not handed over as a `panelClassName` but are overlays: the
// popover's own panel, which the model picker frame defers to.
const EXTRA_SKINS = ['session-model-picker'];

const MARKUP = `
<div id="host" style="padding: 24px; background: var(--st-canvas)">
  <div class="menu-surface" id="menu" role="menu">
    <button class="menu-row" id="plain" role="menuitem"><span class="menu-row__glyph"></span>Rename</button>
    <button class="menu-row action-overflow__row--danger" id="danger" role="menuitem"><span class="menu-row__glyph"></span>Delete</button>
    <button class="menu-row" id="current" role="menuitem" aria-checked="true"><span class="menu-row__glyph"></span>Current</button>
  </div>
  <span id="ink" style="color: var(--st-danger-ink)">ink</span>
  <span id="text" style="color: var(--st-text)">text</span>
  <span id="shadow" style="box-shadow: var(--st-elev-2)">shadow</span>
  <span id="overlay" style="background-color: var(--st-overlay)">overlay</span>
  <span id="destructive" style="border: 1px solid var(--error-text); background-color: var(--st-danger-fill); color: var(--st-on-danger-fill)"></span>
  <span id="line" style="border: 1px solid var(--st-line)">line</span>
</div>`;

describe.skipIf(!chromiumAvailable)(
  'the overlay surface in a real engine',
  () => {
    test.each(['light', 'dark'] as const)(
      'a menu is the one overlay surface and its destructive item is in danger ink (%s)',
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
          const measured = await page.evaluate(() => {
            const style = (selector: string) =>
              getComputedStyle(document.querySelector(selector) as Element);
            const menu = style('#menu');
            return {
              background: menu.backgroundColor,
              overlay: style('#overlay').backgroundColor,
              radius: menu.borderTopLeftRadius,
              shadow: menu.boxShadow,
              expectedShadow: style('#shadow').boxShadow,
              border: menu.borderTopWidth,
              borderColor: menu.borderTopColor,
              lineColor: style('#line').borderTopColor,
              plainHeight: Number.parseFloat(style('#plain').minHeight),
              plainColor: style('#plain').color,
              dangerColor: style('#danger').color,
              currentBackground: style('#current').backgroundColor,
              currentColor: style('#current').color,
              ink: style('#ink').color,
              text: style('#text').color,
            };
          });
          // The overlay panel, computed: not the page canvas.
          expect(measured.background).toBe(measured.overlay);
          expect(measured.background).not.toBe('rgba(0, 0, 0, 0)');
          expect(measured.borderColor).toBe(measured.lineColor);
          expect(measured.shadow).toBe(measured.expectedShadow);
          expect(measured.shadow).not.toBe('none');
          expect(measured.radius).toBe('10px');
          expect(measured.border).toBe('1px');
          // 30px on a fine pointer; the 44px floor is the coarse rule.
          expect(measured.plainHeight).toBe(30);
          // The destructive item is danger ink, its neighbours are the text.
          expect(measured.dangerColor).toBe(measured.ink);
          expect(measured.plainColor).toBe(measured.text);
          expect(measured.dangerColor).not.toBe(measured.plainColor);
          // The chosen item is a soft fill in the text colour, not the accent.
          expect(measured.currentColor).toBe(measured.text);
          expect(measured.currentBackground).not.toBe('rgba(0, 0, 0, 0)');
        } finally {
          await browser.close();
        }
      },
      60_000,
    );

    test.each(['light', 'dark'] as const)(
      'every panel class a component hands to a dialog surface computes the overlay recipe (%s)',
      async (theme) => {
        const panels = discoverPanels().filter(
          ({ classes }) => !(classes in NOT_A_SURFACE),
        );
        // The scan found the real ones: New Project, the automation form's
        // dialog host and the shared Dialog are among them.
        expect(panels.length).toBeGreaterThan(15);
        const classesOf = panels.map(({ classes, dialog }) => ({
          classes: dialog ? `station-dialog ${classes}` : classes,
          key: classes,
        }));
        expect(
          classesOf.some(({ classes }) => /new-project-modal/.test(classes)),
        ).toBe(true);
        const browser = await chromium.launch();
        try {
          const page = await (
            await browser.newContext({ viewport: { width: 800, height: 600 } })
          ).newPage();
          const html = [
            ...classesOf.map(
              ({ classes, key }, index) =>
                `<div class="responsive-surface-overlay">
                  <div class="responsive-surface-panel ${classes}" data-skin="${key}" data-index="${index}">
                    <div class="new-project-modal__actions"></div>
                    <div class="station-dialog__footer"><button class="button button--danger">Delete</button></div>
                  </div>
                </div>`,
            ),
            ...EXTRA_SKINS.map(
              (name) =>
                `<div class="${name}" data-skin="${name}" style="position: static"></div>`,
            ),
          ].join('');
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><style>${CSS}</style></head><body>${MARKUP}${html}</body></html>`,
          );
          const rows = await page.evaluate(
            (partial) => {
              const style = (element: Element) => getComputedStyle(element);
              const overlay = style(
                document.querySelector('#overlay') as Element,
              ).backgroundColor;
              const line = style(
                document.querySelector('#line') as Element,
              ).borderTopColor;
              const destructive = style(
                document.querySelector('#destructive') as Element,
              );
              const shadow = style(
                document.querySelector('#shadow') as Element,
              ).boxShadow;
              return [...document.querySelectorAll('[data-skin]')].map(
                (panel) => {
                  const s = style(panel);
                  const skip =
                    partial[panel.getAttribute('data-skin') ?? ''] ?? [];
                  const wrong: string[] = [];
                  const danger = panel.classList.contains(
                    'station-dialog--danger',
                  );
                  if (danger) {
                    if (s.borderTop !== destructive.borderTop)
                      wrong.push('danger line');
                    const action = style(
                      panel.querySelector('.button--danger') as Element,
                    );
                    if (
                      action.backgroundColor !== destructive.backgroundColor ||
                      action.color !== destructive.color
                    )
                      wrong.push('danger action');
                  } else if (
                    !skip.includes('line') &&
                    (s.borderTopColor !== line || s.borderTopWidth !== '1px')
                  ) {
                    wrong.push('line');
                  }
                  if (s.backgroundColor !== overlay) wrong.push('background');
                  if (
                    !skip.includes('radius') &&
                    s.borderTopLeftRadius !== '10px'
                  )
                    wrong.push('radius');
                  if (!skip.includes('shadow') && s.boxShadow !== shadow)
                    wrong.push('shadow');
                  // The New Project footer sits inside the panel: it is the panel's
                  // surface (or clear), never a darker strip of the page canvas.
                  if (/new-project-modal/.test(panel.className)) {
                    const footer = style(
                      panel.querySelector(
                        '.new-project-modal__actions',
                      ) as Element,
                    ).backgroundColor;
                    if (footer !== overlay && footer !== 'rgba(0, 0, 0, 0)')
                      wrong.push('footer strip');
                  }
                  return { classes: panel.className, wrong };
                },
              );
            },
            Object.fromEntries(
              Object.entries(PARTIAL).map(([key, value]) => [key, value.skip]),
            ),
          );
          const failures = rows
            .filter((row) => row.wrong.length > 0)
            .map((row) => `${row.classes}: ${row.wrong.join(', ')}`);
          expect(failures).toEqual([]);
        } finally {
          await browser.close();
        }
      },
      120_000,
    );
  },
);
