import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  customCssTextViolations,
  LOCAL_REFERENCE_PROPERTIES,
} from '@kontourai/station-contracts/custom-appearance';
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromiumIsInstalled } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Custom appearance in Chromium, through the real modules
 * (docs/decisions/custom-appearance.md): the CSS guard on the parsed sheet,
 * the palette over a named color theme, suspension while a real approval
 * dialog is mounted, the keep bar against hostile CSS, and the countdown.
 */

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const NORD = readFileSync(
  resolve(REPO_ROOT, 'src-ui/public/color-themes/nord.css'),
  'utf8',
);

const FIXTURE = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { sanitizeCustomCss } from '@/lib/custom-appearance/sanitize-css';
import {
  applyCachedCustomAppearance,
  setActiveCustomAppearance,
  getCustomAppearanceSnapshot,
} from '@/lib/custom-appearance/controller';
import { cancelCustomAppearancePreview, customAppearancePreviewBar, previewCustomAppearance } from '@/lib/custom-appearance/preview';
import { PermissionRequestModal } from '@/components/modals/PermissionRequestModal';

const events = [];
let showApproval = null;
function App() {
  const [open, setOpen] = useState(false);
  showApproval = (value) => flushSync(() => setOpen(value));
  return React.createElement(React.Fragment, null,
    React.createElement('div', { className: 'main-content' },
      React.createElement('div', { id: 'probe', 'data-surface': 'sidebar' }, 'Probe'),
      React.createElement('div', { 'data-surface': 'composer' }, 'Compose')),
    React.createElement('svg', { width: 20, height: 20 },
      React.createElement('path', { id: 'probe-path', d: 'M0 0 L10 10' })),
    React.createElement('aside', { 'data-region': 'right' },
      React.createElement('div', { className: 'chat-dock__workspace' },
        React.createElement('aside', { className: 'chat-dock-inbox' }, 'Inbox'),
        React.createElement('div', { className: 'chat-dock__content-area' },
          React.createElement('div', { id: 'dock-transcript', 'data-surface': 'transcript' }, 'Conversation')),
        React.createElement('aside', { className: 'session-context-card' }, 'This chat'))),
    open && React.createElement(PermissionRequestModal, {
      request: { pluginName: 'demo', permissions: [] },
      onApprove: () => events.push('approve'),
      onDeny: () => events.push('deny'),
    }),
  );
}
// Like Station's own root, the app fills the viewport.
document.getElementById('root').style.minHeight = '100vh';
createRoot(document.getElementById('root')).render(React.createElement(App));
const appearance = (css, palette = {}) => ({ version: 1, name: 'Fixture', palette, css });
window.harness = {
  events,
  // The guard alone, with no text check in front of it (the case where only
  // the browser stands between the CSS and the network).
  adoptSanitized: (css) => {
    const { sheet, stripped } = sanitizeCustomCss(css);
    window.__guarded = sheet;
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return stripped;
  },
  dropSanitized: () => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== window.__guarded);
  },
  sanitize: (css) => {
    const { text, stripped } = sanitizeCustomCss(css);
    return { text, stripped };
  },
  setActive: (css, palette) => setActiveCustomAppearance(css === null ? null : appearance(css, palette)),
  setVisual: (visual) => setActiveCustomAppearance({ ...appearance(''), visual }),
  snapshot: () => getCustomAppearanceSnapshot(),
  applyCached: () => applyCachedCustomAppearance(),
  bar: () => {
    const bar = customAppearancePreviewBar();
    if (!bar) return null;
    const r = bar.keepRect();
    return { reason: bar.keepBlockedReason(), x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width };
  },
  showApproval: (value) => showApproval(value),
  report: (css, palette) => new Promise((resolve) => previewCustomAppearance(appearance(css, palette), {
    fromAgent: true,
    proposalId: 'proposal-1',
    onKeep: () => undefined,
    onDiscard: () => undefined,
    onReport: (report) => {
      cancelCustomAppearancePreview();
      resolve(report);
    },
  })),
  previewPalette: (palette) => previewCustomAppearance(appearance('', palette), {
    fromAgent: true,
    onKeep: () => events.push('keep'),
    onDiscard: () => events.push('discard'),
    onRevert: () => events.push('revert'),
  }),
  preview: (css, seconds = 20) => previewCustomAppearance(appearance(css), {
    fromAgent: true,
    seconds,
    onKeep: () => events.push('keep'),
    onDiscard: () => events.push('discard'),
    onRevert: () => events.push('revert'),
  }),
};
`;

describe('custom appearance in Chromium', () => {
  let browser: Browser;
  let page: Page;
  const fetched: string[] = [];
  /** Every image or stylesheet request, same origin included. */
  const subresources: string[] = [];

  beforeAll(async () => {
    if (!chromiumIsInstalled(REPO_ROOT))
      throw new Error(
        'Playwright Chromium is not installed in this worktree; install it with `npm run install:playwright`.',
      );
    const fixture = await scrollBrowserFixture(FIXTURE, [], {
      viewport: { width: 1024, height: 700 },
    });
    browser = fixture.browser;
    page = fixture.page;
    // Anything the CSS tries to load leaves the fixture origin.
    page.on('request', (request) => {
      const url = request.url();
      if (!url.startsWith('http://station.test/')) fetched.push(url);
      if (['image', 'stylesheet', 'font'].includes(request.resourceType()))
        subresources.push(url);
    });
    await page.route('http://evil.test/**', (route) => route.abort());
    await page.waitForFunction(() => 'harness' in window);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  test('typed visual styling reaches its consumers, pauses only panel opacity for approvals, and clears', async () => {
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--k-panel', '#16212c'),
    );
    await harness('setVisual', { radius: 20, fontSize: 18, panelOpacity: 0.6 });
    expect(
      await page.evaluate(
        () =>
          getComputedStyle(document.querySelector('[data-surface="composer"]')!)
            .borderRadius,
      ),
    ).toBe('20px');
    // Resolved, not the custom property's text: --st-body is a calc() so the
    // device's Text size still scales a person's own body size.
    const bodySize = () =>
      page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.fontSize = 'var(--st-body)';
        document.body.append(probe);
        const size = getComputedStyle(probe).fontSize;
        probe.remove();
        return size;
      });
    expect(await bodySize()).toBe('18px');
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--st-font-scale', '1.25'),
    );
    expect(await bodySize()).toBe('22.5px');
    await page.evaluate(() =>
      document.documentElement.style.removeProperty('--st-font-scale'),
    );
    const composer = () =>
      page.evaluate(() => {
        const style = getComputedStyle(
          document.querySelector('[data-surface="composer"]')!,
        );
        return { radius: style.borderRadius, fill: style.backgroundColor };
      });
    const translucent = await composer();
    expect(translucent.fill).not.toBe('rgba(0, 0, 0, 0)');
    // Radius and text size move nothing and disguise nothing, so they stay;
    // panel opacity could make a decision's host translucent, so it pauses.
    await harness('showApproval', true);
    expect(await composer()).toEqual({
      radius: '20px',
      fill: 'rgba(0, 0, 0, 0)',
    });
    expect(await bodySize()).toBe('18px');
    expect(
      (await harness<{ suspendedForDecision: boolean }>('snapshot'))
        .suspendedForDecision,
    ).toBe(true);
    await harness('showApproval', false);
    expect(await composer()).toEqual(translucent);
    await harness('setActive', null);
    expect(await bodySize()).not.toBe('18px');
    await page.evaluate(() =>
      document.documentElement.style.removeProperty('--k-panel'),
    );
  });

  // docs/decisions/custom-appearance.md: over a scene the chat list lets more
  // of it through than the bars do, and the details card stands on the whole
  // panel; text over the moon or sun stays readable in each. A decision keeps the
  // landscape and draws its own surface on the opaque panel.
  test('the dock keeps the page covered: its chat list lets the scene through, its details card is the whole panel, and a decision keeps the landscape on an opaque surface', async () => {
    const base = await page.addStyleTag({
      content: `:root { --k-bg: #101820; --k-panel: #16212c;
          --st-warning-soft: rgba(200, 150, 0, 0.14) }
        .chat-dock-inbox, .session-context-card { background-color: var(--k-panel); }
        ${readFileSync(resolve(REPO_ROOT, 'src-ui/src/components/StationLandscape.css'), 'utf8')}`,
    });
    const landscape = () =>
      page.evaluate(() => {
        const layer = document.createElement('div');
        layer.className = 'workspace-landscape';
        document.body.append(layer);
        const display = getComputedStyle(layer).display;
        layer.remove();
        return display;
      });
    const colors = () =>
      Promise.all(
        ['.chat-dock-inbox', '.session-context-card'].map((selector) =>
          page
            .locator(selector)
            .evaluate((pane) => getComputedStyle(pane).backgroundColor),
        ),
      );
    const solid = ['rgb(22, 33, 44)', 'rgb(22, 33, 44)'];
    try {
      expect(await colors()).toEqual(solid);
      expect(await landscape()).toBe('none');
      await harness('setVisual', { landscape: 1, panelOpacity: 0.5 });
      const tint = await colors();
      expect(tint[0], 'the chat list').toMatch(/ \/ 0\.6\)$/);
      // The whole panel colour, with no alpha.
      expect(tint[1], 'the details card').toMatch(
        /^(rgb\(22, 33, 44\)|color\(srgb [0-9. ]+\))$/,
      );
      expect(
        await page
          .locator('.chat-dock__workspace')
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      ).toBe('rgb(16, 24, 32)');
      // The approval card's own wash is translucent; over the scene it is
      // laid on the theme's opaque panel instead.
      const card = await page.evaluate(() => {
        const call = document.createElement('div');
        call.className = 'tool-call';
        call.id = 'approval-probe';
        call.style.backgroundColor = 'rgba(200, 150, 0, 0.14)';
        const review = document.createElement('div');
        review.className = 'approval-review-card';
        call.append(review);
        document.getElementById('dock-transcript')!.append(call);
        const style = getComputedStyle(call);
        return { color: style.backgroundColor, image: style.backgroundImage };
      });
      expect(card.color).toBe('rgb(22, 33, 44)');
      expect(card.image).toContain('linear-gradient');
      expect(await landscape()).toBe('block');
      // Station draws the landscape itself: a decision keeps it, the
      // columns that show it, and the card's opaque surface.
      await harness('showApproval', true);
      expect(await landscape()).toBe('block');
      expect(await colors()).toEqual(tint);
      expect(
        await page
          .locator('#approval-probe')
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      ).toBe('rgb(22, 33, 44)');
      // Panel opacity is what the decision holds back here…
      expect(
        (await harness<{ suspendedForDecision: boolean }>('snapshot'))
          .suspendedForDecision,
      ).toBe(true);
      // …and a landscape alone has nothing held back.
      await harness('setVisual', { landscape: 1 });
      expect(await landscape()).toBe('block');
      expect(
        (await harness<{ suspendedForDecision: boolean }>('snapshot'))
          .suspendedForDecision,
      ).toBe(false);
      await harness('setVisual', { landscape: 1, panelOpacity: 0.5 });
      await harness('showApproval', false);
      expect(await colors()).toEqual(tint);
      await harness('setActive', null);
      expect(await colors()).toEqual(solid);
    } finally {
      await page.evaluate(() =>
        document.getElementById('approval-probe')?.remove(),
      );
      await harness('showApproval', false);
      await harness('setActive', null);
      await base.evaluate((element) =>
        element.parentNode?.removeChild(element),
      );
    }
  });

  test('photos leave gaps visible and protect reading surfaces across theme switches', async () => {
    const style = await page.addStyleTag({
      content: `${readFileSync(resolve(REPO_ROOT, 'src-ui/src/tokens.css'), 'utf8')}
        ${readFileSync(resolve(REPO_ROOT, 'src-ui/src/components/inbox-row/InboxRow.css'), 'utf8')}
        :root { --k-bg:#0a0e13; --k-panel:#101820; --bg-tertiary:#283040; }
        :root.light-photo { --k-bg:#f5f4ef; --k-panel:#ffffff; }`,
    });
    const dock = page.locator('.chat-dock__workspace');
    const rows = dock.locator('[data-photo-probe]');
    const colors = () =>
      rows.evaluateAll((elements) =>
        elements.map((el) => getComputedStyle(el).backgroundColor),
      );
    const photo = () =>
      dock.evaluate((el) => getComputedStyle(el).backgroundImage);
    try {
      const dataUrl = await dock.evaluate((el) => {
        for (const [parent, name] of [
          ['.chat-dock-inbox', 'inbox-row'],
          ['#dock-transcript', 'message-row'],
          ['.session-context-card', 'session-context-card__rows'],
        ] as const) {
          const row = document.createElement('div');
          row.dataset.photoProbe = '';
          row.className = name;
          if (name === 'message-row') row.dataset.surface = 'message';
          el.querySelector(parent)!.append(row);
        }
        const canvas = document.createElement('canvas');
        canvas.width = 2;
        canvas.height = 1;
        const context = canvas.getContext('2d')!;
        context.fillRect(0, 0, 1, 1);
        context.fillStyle = 'white';
        context.fillRect(1, 0, 1, 1);
        return canvas.toDataURL();
      });
      await harness('setVisual', {
        background: { dataUrl, size: 'tile', position: 'center', dim: 0 },
        panelOpacity: 0.5,
      });
      expect(await photo()).toContain(dataUrl);
      expect(await colors()).toEqual([
        'rgb(16, 24, 32)',
        'rgb(10, 14, 19)',
        'rgb(16, 24, 32)',
      ]);
      const inboxRow = dock.locator('.inbox-row[data-photo-probe]');
      await inboxRow.evaluate((el) =>
        el.classList.add('inbox-row--touch', 'is-current'),
      );
      expect((await colors())[0]).toBe('rgb(40, 48, 64)');
      await inboxRow.evaluate((el) => el.classList.remove('is-current'));
      await page.evaluate(() =>
        document.documentElement.classList.add('light-photo'),
      );
      expect(await colors()).toEqual([
        'rgb(255, 255, 255)',
        'rgb(245, 244, 239)',
        'rgb(255, 255, 255)',
      ]);
      await page.emulateMedia({ contrast: 'more' });
      expect(await photo()).toBe('none');
      await page.emulateMedia({
        contrast: 'no-preference',
        forcedColors: 'active',
      });
      expect(await photo()).toBe('none');
      await page.emulateMedia({ forcedColors: 'none' });
      expect(await photo()).toContain(dataUrl);
      await harness('setVisual', { landscape: 0.65 });
      expect(await colors()).toEqual(Array(3).fill('rgba(0, 0, 0, 0)'));
    } finally {
      await page.emulateMedia({
        contrast: 'no-preference',
        forcedColors: 'none',
      });
      await harness('setActive', null);
      await rows.evaluateAll((elements) =>
        elements.forEach((el) => el.remove()),
      );
      await page.evaluate(() =>
        document.documentElement.classList.remove('light-photo'),
      );
      await style.evaluate((element) =>
        element.parentNode?.removeChild(element),
      );
    }
  });

  test('a typed raster background remains visible in a sibling dock when mobile hides main content', async () => {
    const image =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jU1sAAAAASUVORK5CYII=';
    const backdrop = await page.addStyleTag({
      content: `:root {--k-bg:#101820;--k-panel:#16212c}
        .chat-dock__content-area, #dock-transcript {background-color: var(--k-panel)}`,
    });
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await harness('setVisual', {
        background: {
          dataUrl: image,
          size: 'cover',
          position: 'center',
          dim: 0.4,
        },
        panelOpacity: 0.7,
      });
      await page.locator('.main-content').evaluate((element) => {
        (element as HTMLElement).style.display = 'none';
      });
      expect(await page.locator('#dock-transcript').isVisible()).toBe(true);
      const surfaceColors = () =>
        page
          .locator('.chat-dock__content-area, #dock-transcript')
          .evaluateAll((elements) =>
            elements.map(
              (element) => getComputedStyle(element).backgroundColor,
            ),
          );
      expect(await surfaceColors()).toEqual([
        'rgba(0, 0, 0, 0)',
        'rgba(0, 0, 0, 0)',
      ]);
      expect(
        await page
          .locator('.chat-dock__workspace')
          .evaluate((element) => getComputedStyle(element).backgroundImage),
      ).toContain('data:image/png;base64,');
      await harness('showApproval', true);
      expect(await surfaceColors()).toEqual([
        'rgb(22, 33, 44)',
        'rgb(22, 33, 44)',
      ]);
      expect(
        await page
          .locator('.chat-dock__workspace')
          .evaluate((element) => getComputedStyle(element).backgroundImage),
      ).toBe('none');
      await harness('showApproval', false);
    } finally {
      await harness('setActive', null);
      await page.locator('.main-content').evaluate((element) => {
        (element as HTMLElement).style.display = '';
      });
      await page.setViewportSize({ width: 1024, height: 700 });
      await backdrop.evaluate((element) =>
        element.parentNode?.removeChild(element),
      );
    }
  });

  const probe = (property: string) =>
    page.evaluate(
      (name) =>
        getComputedStyle(document.getElementById('probe')!).getPropertyValue(
          name,
        ),
      property,
    );
  const harness = <T>(fn: string, ...args: unknown[]) =>
    page.evaluate(({ fn, args }) => (window as any).harness[fn](...args) as T, {
      fn,
      args,
    });

  test('the guard drops escaped, obfuscated and indirect fetches and keeps the rest', async () => {
    const hostile = [
      '@import url(http://evil.test/import.css);',
      '@import "http://evil.test/import2.css";',
      '@font-face { font-family: x; src: url(http://evil.test/font.woff2); }',
      '#probe { color: rgb(1, 2, 3); }',
      '#probe { background-image: \\75 rl(http://evil.test/escaped.png); }',
      '#probe { background-image: URL( "http://evil.test/upper.png" ); }',
      '#probe { background: red image-set("http://evil.test/set.png" 1x); }',
      '#probe { background-image: -webkit-image-set(url(http://evil.test/wset.png) 1x); }',
      '#probe { --remote: url(http://evil.test/var.png); background-image: var(--remote); }',
      '#probe { --escaped: \\75rl(http://evil.test/var2.png); }',
      '#probe { background: var(--nothing, url(http://evil.test/fallback.png)) no-repeat; }',
      '@media (min-width: 1px) { #probe { list-style-image: url(http://evil.test/media.png); } }',
      '@supports (display: grid) { #probe { cursor: url(http://evil.test/cursor.png), auto; } }',
      '@keyframes k { from { background-image: url(http://evil.test/frame.png); } }',
      '#probe { & span { background-image: url(http://evil.test/nested.png); } }',
      '@property --p { syntax: "<url>"; inherits: false; initial-value: url(http://evil.test/prop.png); }',
      '#probe { mask-image: url("data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22/>"); border-top: 3px solid rgb(4, 5, 6); }',
    ].join('\n');
    const { text, stripped } = await harness<{
      text: string;
      stripped: { what: string; reason: string }[];
    }>('sanitize', hostile);
    expect(text.toLowerCase()).not.toContain('evil.test');
    expect(text).not.toContain('@import');
    expect(text).not.toContain('@font-face');
    expect(text).not.toContain('@property');
    // What is not a fetch survives.
    expect(text).toContain('rgb(1, 2, 3)');
    expect(text).toContain('data:image/svg+xml');
    expect(stripped.map((s) => s.what)).toEqual(
      expect.arrayContaining([
        '@font-face',
        '@property',
        'background-image',
        '--remote',
        '--escaped',
      ]),
    );

    // The apply path refuses the hostile text outright (the same text check
    // the server runs), and applies the guard's output.
    await harness('setActive', hostile);
    expect(await probe('color')).not.toBe('rgb(1, 2, 3)');
    await harness('setActive', text);
    await page.waitForTimeout(300);
    expect(await probe('color')).toBe('rgb(1, 2, 3)');
    expect(await probe('border-top-color')).toBe('rgb(4, 5, 6)');
    expect(await probe('background-image')).toBe('none');
    expect(fetched.filter((url) => url.includes('evil.test'))).toEqual([]);
    await harness('setActive', null);
  });

  test('the palette applies on top of a named color theme and leaves its other roles alone', async () => {
    await page.addStyleTag({ content: NORD });
    await page.evaluate(() => {
      const root = document.documentElement;
      root.setAttribute('data-theme', 'dark');
      root.setAttribute('data-color-theme', 'nord');
      root.setAttribute('data-color-theme-flavor', 'polar-night');
      root.setAttribute('data-color-theme-accent', 'frost');
    });
    const rootVar = (name: string) =>
      page.evaluate(
        (n) =>
          getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
        name,
      );
    const nordBg = await rootVar('--k-bg');
    const nordPanel = await rootVar('--k-panel');
    expect(nordBg).not.toBe('');
    await harness('setActive', '', {
      dark: { roles: { '--k-bg': '#101418' }, accent: '#7cc4ff' },
      light: { roles: { '--k-bg': '#fafafa' } },
    });
    expect(await rootVar('--k-bg')).toBe('#101418');
    expect(await rootVar('--k-panel')).toBe(nordPanel);
    expect(await rootVar('--k-action')).toBe('#7cc4ff');
    expect(await rootVar('--k-action-contrast')).toBe('#000000');
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-theme', 'light'),
    );
    expect(await rootVar('--k-bg')).toBe('#fafafa');
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-theme', 'dark'),
    );
    await harness('setActive', null);
    expect(await rootVar('--k-bg')).toBe(nordBg);
  });

  test('custom CSS is off while an approval dialog is mounted; the palette stays', async () => {
    await harness('setActive', '#probe { color: rgb(9, 8, 7) !important; }', {
      dark: { roles: { '--k-bg': '#101418' } },
    });
    expect(await probe('color')).toBe('rgb(9, 8, 7)');
    await harness('showApproval', true);
    expect(await page.getByRole('button', { name: 'Approve' }).count()).toBe(1);
    expect(await probe('color')).not.toBe('rgb(9, 8, 7)');
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue('--k-bg')
          .trim(),
      ),
    ).toBe('#101418');
    expect(
      (await harness<{ suspendedForDecision: boolean }>('snapshot'))
        .suspendedForDecision,
    ).toBe(true);
    await harness('showApproval', false);
    expect(await probe('color')).toBe('rgb(9, 8, 7)');
    await harness('setActive', null);
  });

  const host = () => page.locator('station-appearance-preview');
  const keepBox = () => host().boundingBox();
  type Bar = { reason: string | null; x: number; y: number; width: number };
  const bar = () => harness<Bar | null>('bar');
  const lastEvent = () =>
    page.evaluate(() => (window as any).harness.events.slice(-1)[0]);

  test('a transparent overlay from inside the app cannot cover Keep; a real click keeps', async () => {
    await harness(
      'preview',
      '#probe::after { content: ""; position: fixed; inset: 0; z-index: 2147483647; background: transparent; }',
    );
    const box = await keepBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(40);
    expect(box!.y + box!.height).toBeLessThanOrEqual(701);
    await expect.poll(async () => (await bar())?.reason).toBeNull();
    // A real pointer click at Keep (the shadow root is closed to locators).
    const keep = (await bar())!;
    await page.mouse.click(keep.x, keep.y);
    expect(await lastEvent()).toBe('keep');
    expect(await host().count()).toBe(0);
  });

  test('display:none on everything cannot hide the bar into a kept state: Escape reverts', async () => {
    await harness('preview', '* { display: none !important; }');
    const snapshot = await harness<{ previewing: unknown }>('snapshot');
    expect(snapshot.previewing).not.toBeNull();
    expect((await bar())?.reason).toBe('This preview hides the page.');
    await page.keyboard.press('Escape');
    expect(await lastEvent()).toBe('revert');
    expect(
      (await harness<{ previewing: unknown }>('snapshot')).previewing,
    ).toBeNull();
  });

  test('html{opacity:0} disables Keep with a reason; restyling the host does nothing', async () => {
    await harness(
      'preview',
      'html { opacity: 0 !important; } station-appearance-preview { display: none !important; top: -500px !important; }',
    );
    const box = await keepBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThan(600);
    await expect
      .poll(async () => (await bar())?.reason)
      .toBe('This preview hides the page.');
    // A click on disabled Keep keeps nothing.
    const keep = (await bar())!;
    await page.mouse.click(keep.x, keep.y);
    expect(await harness<{ previewing: unknown }>('snapshot')).toMatchObject({
      previewing: expect.anything(),
    });
    expect(await lastEvent()).not.toBe('keep');
    await page.keyboard.press('Escape');
    expect(await lastEvent()).toBe('revert');
  });

  test('a previewed proposal reports matched hooks, the contrast it changed and what the guard removed', async () => {
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-theme', 'dark'),
    );
    const report = await harness<{
      proposalId: string;
      mode: string;
      hooks: { id: string; matched: number }[];
      contrast: { foreground: string; surface: string; pass: boolean }[];
      stripped: { what: string }[];
    }>(
      'report',
      // @namespace must lead the sheet to parse at all.
      '@namespace svg "http://www.w3.org/2000/svg"; #probe { color: red; } #probe { background-image: url(data:image/png;base64,AAAA); }',
      { dark: { roles: { '--k-bg': '#101418', '--k-text': '#1a1a1a' } } },
    );
    expect(report.proposalId).toBe('proposal-1');
    expect(report.mode).toBe('dark');
    expect(report.hooks.find((h) => h.id === 'sidebar')?.matched).toBe(1);
    expect(report.hooks.find((h) => h.id === 'composer')?.matched).toBe(1);
    expect(report.hooks.find((h) => h.id === 'menu')?.matched).toBe(0);
    // The text it made unreadable is reported; a pair it did not touch is not.
    expect(report.contrast).toContainEqual(
      expect.objectContaining({
        foreground: '--k-text',
        surface: '--k-bg',
        pass: false,
      }),
    );
    expect(
      report.contrast.every(
        (r) =>
          ['--k-text', '--k-bg'].includes(r.foreground) ||
          ['--k-text', '--k-bg'].includes(r.surface),
      ),
    ).toBe(true);
    expect(report.stripped.map((s) => s.what)).toContain('@namespace');
    expect(await host().count()).toBe(0);
  });

  test('the host pseudo-elements cannot draw a fake label over Keep', async () => {
    await harness(
      'preview',
      'station-appearance-preview::after, *::before { content: "Discard (safe)" !important; display: block !important; position: fixed; right: 0; bottom: 0; width: 260px; height: 70px; background: #b00; pointer-events: none; }',
    );
    const pseudo = await page.evaluate(() => {
      const host = document.querySelector('station-appearance-preview')!;
      return [
        getComputedStyle(host, '::after').content,
        getComputedStyle(host, '::before').content,
      ];
    });
    expect(pseudo).toEqual(['none', 'none']);
    await expect.poll(async () => (await bar())?.reason).toBeNull();
    await page.keyboard.press('Escape');
    expect(await lastEvent()).toBe('revert');
  });

  test("Keep is off while an approval holds the preview's CSS back", async () => {
    await harness('showApproval', true);
    await harness('preview', '#probe { color: rgb(5, 5, 5) !important; }');
    expect(await probe('color')).not.toBe('rgb(5, 5, 5)');
    await expect
      .poll(async () => (await bar())?.reason)
      .toBe('Answer the approval first.');
    await page.keyboard.press('Escape');
    await harness('showApproval', false);
  });

  test('a preview whose palette makes text unreadable cannot be kept', async () => {
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-theme', 'dark'),
    );
    await harness('previewPalette', {
      dark: { roles: { '--k-bg': '#101418', '--k-text': '#1a1a1a' } },
    });
    await expect
      .poll(async () => (await bar())?.reason)
      .toBe('Hard to read in dark mode.');
    await page.keyboard.press('Escape');
  });

  test('a palette unreadable only in the mode not on screen cannot be kept', async () => {
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-theme', 'dark'),
    );
    await harness('previewPalette', {
      light: { roles: { '--k-bg': '#000000' } },
    });
    // Dark is on screen and reads fine, so the bar names the mode that fails.
    await expect
      .poll(async () => (await bar())?.reason)
      .toBe('Hard to read in light mode.');
    // Rating the other mode leaves the mode on screen as it was.
    expect(
      await page.evaluate(() =>
        document.documentElement.getAttribute('data-theme'),
      ),
    ).toBe('dark');
    await page.keyboard.press('Escape');
  });

  test('the previewed CSS cannot flip the bar right to left', async () => {
    await harness(
      'preview',
      'station-appearance-preview, :root { direction: rtl !important; }',
    );
    const keep = (await bar())!;
    // Keep stays at the right end of the bar, beside Discard.
    expect(keep.x).toBeGreaterThan(700);
    await page.keyboard.press('Escape');
  });

  test('the report rates the palette over the theme, not what the CSS computes from page content', async () => {
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-theme', 'dark'),
    );
    const report = await harness<{
      contrast: { foreground: string; surface: string; pass: boolean }[];
    }>(
      'report',
      // A content-conditional role: readable only if the CSS were rated.
      ':root:has(#probe) { --k-text: #111111 !important; }',
      { dark: { roles: { '--k-bg': '#0a0a0a', '--k-text': '#f0f0f0' } } },
    );
    expect(
      report.contrast.filter((r) => r.foreground === '--k-text' && !r.pass),
    ).toEqual([]);
  });

  test('a page overlay drawn by html or body, or a hidden body, disables Keep', async () => {
    for (const css of [
      'html::after { content: ""; position: fixed; inset: 0; z-index: 2147483646; background: #123; }',
      'body::before { content: ""; position: fixed; inset: 0; z-index: 2147483646; background: #123; }',
      'body { opacity: 0 !important; }',
      'body { transform: translateX(-100%); }',
    ]) {
      await harness('preview', css);
      await expect
        .poll(async () => (await bar())?.reason, { timeout: 3000 })
        .toMatch(/covers the page|hides the page/);
      await page.keyboard.press('Escape');
    }
  });

  test('a sheet the CSSOM re-escapes is not refused, and a refused sheet is reported', async () => {
    const kept = await harness<{ text: string; stripped: { what: string }[] }>(
      'sanitize',
      `[title='"'] { color: red; } #probe::before { content: '"'; } div { color: blue; }`,
    );
    expect(kept.stripped).toEqual([]);
    expect(kept.text).toContain('div { color: blue; }');
    // A backslash where var() re-tokenizes it is still refused.
    const refused = await harness<{
      stripped: { what: string; reason: string }[];
    }>(
      'sanitize',
      '#probe { background: var(--n, \\75 rl(http://evil.test/v.png)); }',
    );
    expect(refused.stripped.map((s) => s.reason)).toContain('escape');
  });

  test('the countdown reverts a preview nobody answers', async () => {
    await harness('preview', '#probe { color: rgb(3, 3, 3) !important; }', 2);
    expect(await probe('color')).toBe('rgb(3, 3, 3)');
    await page.waitForTimeout(2600);
    expect(await lastEvent()).toBe('revert');
    expect(await probe('color')).not.toBe('rgb(3, 3, 3)');
    expect(await host().count()).toBe(0);
  });

  test.each([
    [
      'a ";" inside a string cannot split a var() declaration',
      '#probe { display: list-item; --e: inside; list-style: var(--e) ";" \\75 rl(http://evil.test/split2.png); }',
    ],
    [
      'a backslash in a url() cannot turn data: into a same-origin path',
      '#probe { background-image: url("\\\\data:/../same-origin-probe.png"); }',
    ],
    [
      'a backslash in a url() cannot turn #fragment into a page load',
      '#probe { background-image: url("\\\\#frag"); }',
    ],
    [
      'url(#id) outside filter, mask, clip-path and marker is a page load',
      '#probe { background-image: url(#frag2); }',
    ],
  ])('the guard alone: %s', async (_name, css) => {
    subresources.length = 0;
    const before = fetched.length;
    await harness('adoptSanitized', css);
    await page.waitForTimeout(400);
    await page.evaluate(
      () => getComputedStyle(document.getElementById('probe')!).backgroundImage,
    );
    await page.waitForTimeout(200);
    await harness('dropSanitized');
    expect(subresources).toEqual([]);
    expect(fetched.slice(before)).toEqual([]);
  });

  test.each([
    ['-webkit-mask-box-image-source', 'url(#nope)'],
    ['-webkit-mask-box-image', 'url(#f) 10 stretch'],
    ['border-image', 'url(#nope) 30'],
  ])(
    'the guard alone: %s with a fragment URL is a page load and is removed',
    async (property, value) => {
      subresources.length = 0;
      const stripped = await harness<{ what: string }[]>(
        'adoptSanitized',
        `#probe { border: 3px solid; ${property}: ${value}; }`,
      );
      await page.waitForTimeout(400);
      await harness('dropSanitized');
      expect(stripped.length).toBeGreaterThan(0);
      expect(subresources).toEqual([]);
    },
  );

  test.each([...LOCAL_REFERENCE_PROPERTIES])(
    'the guard alone: %s keeps url(#nope) and Chromium makes no request for it',
    async (property) => {
      subresources.length = 0;
      const stripped = await harness<{ what: string }[]>(
        'adoptSanitized',
        `#probe, #probe-path { ${property}: url(#nope); }`,
      );
      await page.waitForTimeout(400);
      await page.evaluate(
        (name) =>
          getComputedStyle(
            document.getElementById('probe-path')!,
          ).getPropertyValue(name),
        property,
      );
      await harness('dropSanitized');
      expect(stripped).toEqual([]);
      expect(subresources).toEqual([]);
    },
  );

  test.each([
    [
      `#probe { background-image: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'); }`,
      false,
    ],
    [`#probe::before { content: '"' url(data:,x); }`, false],
    [
      `#probe { background-image: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"); }`,
      true,
    ],
    [`[title='"'] { color: red; } div { color: blue; }`, true],
    [`#probe::before { content: '"'; }`, true],
  ])('server and browser agree on %s', async (css, accepted) => {
    const server = customCssTextViolations(css);
    const { stripped } = await harness<{ stripped: unknown[] }>(
      'sanitize',
      css,
    );
    expect(server.length === 0, 'server accepts').toBe(accepted);
    expect(stripped.length === 0, 'browser keeps everything').toBe(accepted);
  });

  test('url(#id) in a filter stays a local reference', async () => {
    const stripped = await harness<{ what: string }[]>(
      'adoptSanitized',
      '#probe { filter: url(#glow); }',
    );
    await harness('dropSanitized');
    expect(stripped).toEqual([]);
  });

  test('hostile CSS written straight into the pre-paint cache fetches nothing', async () => {
    subresources.length = 0;
    const before = fetched.length;
    await page.evaluate(() => {
      localStorage.setItem(
        'station-custom-appearance-v1',
        JSON.stringify({
          version: 2,
          appearance: {
            version: 1,
            name: 'Cached',
            palette: {},
            css: '#probe { background-image: url(http://evil.test/cache.png); } #probe { border-image: url(/same-origin-cache.png) 30; border: 3px solid; } @import url(http://evil.test/cache.css);',
          },
        }),
      );
    });
    await harness('applyCached');
    await page.waitForTimeout(500);
    expect(subresources).toEqual([]);
    expect(fetched.slice(before)).toEqual([]);
    await harness('setActive', null);
  });

  // Last: it reloads the page.
  test('a near-limit sheet whose sanitized form outgrows the limit still applies from the cache after a reload', async () => {
    const filler = '.c{background:red}'.repeat(2700);
    const css = `${filler}#probe{color:rgb(7, 7, 7)}`;
    expect(css.length).toBeLessThan(50_000);
    const { text } = await harness<{ text: string }>('sanitize', css);
    // The case that broke the cache: the CSSOM's serialization is longer.
    expect(text.length).toBeGreaterThan(50_000);
    await harness('setActive', css);
    expect(await probe('color')).toBe('rgb(7, 7, 7)');
    await page.reload();
    await page.waitForFunction(() => 'harness' in window);
    expect(await probe('color')).not.toBe('rgb(7, 7, 7)');
    await harness('applyCached');
    expect(await probe('color')).toBe('rgb(7, 7, 7)');
  });
});
