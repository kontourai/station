/**
 * @vitest-environment jsdom
 *
 * The editor's mobile Save bar (`DetailHeader`'s `mobileFooter`) is fixed to
 * the bottom of the screen, so a form control that scrolled under it was a
 * second touch target beneath Cancel and Save: the Gallery's overlap findings
 * on the agent editor (`Cancel / select`, `Save changes / select`). The route's
 * scrollport now ends at the bar, so a control scrolls clear of it.
 *
 * Because that scrollport ends at the bar, the bar cannot be a descendant of
 * it: the Gallery's hit-target audit reads a control's reach from the clipping
 * ancestors around it, and a bar inside a scrollport that ends where the bar
 * starts reads as clipped away. The bar mounts in the shell's footer slot
 * (`DetailFooterSlot`), a sibling of the route outlet. The first block pins
 * that placement and what must not change around it (one Save, the tab order,
 * removal on unmount).
 *
 * jsdom computes no layout, so the second block renders the real header, puts
 * its markup into Chromium inside the shell's scroll region with the
 * cascade-resolved stylesheets, scrolls a select across the bar, and runs the
 * Gallery's own hit-target audit.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import { DetailFooterSlot } from '../components/DetailFooterSlot';
import { DetailHeader } from '../components/DetailHeader';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../components/DetailHeader.css',
  '../components/editor-controls.css',
  '../components/SplitPaneLayout.css',
  '../views/editor-layout.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

/** The Cancel and Save pair every editor hands `mobileFooter`. */
function saveBar() {
  return (
    <>
      <button type="button" className="editor-btn">
        Cancel
      </button>
      <button type="button" className="editor-btn editor-btn--primary">
        Save changes
      </button>
    </>
  );
}

/** A long form: twelve fields and a select, then room to scroll. */
function longForm() {
  return (
    <div style={{ padding: '0 16px' }}>
      {Array.from({ length: 12 }, (_, index) => (
        <label key={index} style={{ display: 'block', margin: '24px 0' }}>
          Field {index}
          <input className="editor-input" style={{ width: '100%' }} />
        </label>
      ))}
      <label style={{ display: 'block', margin: '24px 0' }}>
        Provider
        <select id="provider" className="editor-select">
          <option>Use the app default</option>
        </select>
      </label>
      <div style={{ height: 1200 }} />
    </div>
  );
}

/**
 * The shell around a route: the route outlet, then the footer slot and a
 * stand-in for the chat dock, in the order `App` mounts them.
 */
function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app__main">
      <main className="main-content">
        <div className="content-view">{children}</div>
      </main>
      <DetailFooterSlot />
      <button type="button" className="chat-dock" />
    </div>
  );
}

/** The shell's route outlet around an editor: header, a long form, the bar. */
function editorMarkup(): string {
  const { container, unmount } = render(
    <Shell>
      <DetailHeader title="Support Agent" mobileFooter={saveBar()} />
      {longForm()}
    </Shell>,
  );
  const html = container.innerHTML;
  unmount();
  return html;
}

/**
 * The framed editor as it mounts on a phone: portaled into a `position: fixed`
 * split pane, whose own scroller (`.agent-inline-editor__body`) holds the form.
 * Its box is the viewport's, not the route outlet's, so only the pane's own
 * rule can end it at the bar.
 */
function portaledEditorMarkup(): string {
  const { container, unmount } = render(
    <Shell>
      <div className="split-pane__right split-pane__right--visible split-pane__right--sheet split-pane__right--portaled">
        <div className="agent-inline-editor">
          <DetailHeader title="Support Agent" mobileFooter={saveBar()} />
          <div className="agent-inline-editor__body">{longForm()}</div>
        </div>
      </div>
    </Shell>,
  );
  const html = container.innerHTML;
  unmount();
  return html;
}

describe('the editor’s mobile Save bar mounts in the shell’s footer slot', () => {
  afterEach(cleanup);

  test('it renders outside the route outlet it is fixed over, and once', () => {
    const { container } = render(
      <Shell>
        <DetailHeader title="Support Agent" mobileFooter={saveBar()} />
        {longForm()}
      </Shell>,
    );
    const outlet = container.querySelector('.content-view');
    const bars = container.querySelectorAll('.detail-header__mobile-footer');
    expect(outlet).not.toBeNull();
    expect(bars).toHaveLength(1);
    expect(outlet?.contains(bars[0] ?? null)).toBe(false);
    expect(bars[0]?.parentElement?.className).toBe('detail-footer-slot');
    expect(
      container.querySelectorAll('.detail-header__mobile-footer button'),
    ).toHaveLength(2);
  });

  test('the tab order runs from the form to Cancel and Save, then the dock', () => {
    const { container } = render(
      <Shell>
        <DetailHeader title="Support Agent" mobileFooter={saveBar()} />
        {longForm()}
      </Shell>,
    );
    const order = Array.from(
      container.querySelectorAll<HTMLElement>(
        'input, select, .detail-header__mobile-footer button, .chat-dock',
      ),
    ).map((element) => {
      if (element.matches('input, select')) return 'form';
      if (element.matches('.chat-dock')) return 'dock';
      return element.textContent ?? '';
    });
    expect(order.slice(-4)).toEqual(['form', 'Cancel', 'Save changes', 'dock']);
  });

  test('it is removed when the view unmounts', () => {
    const { container, rerender } = render(
      <Shell>
        <DetailHeader title="Support Agent" mobileFooter={saveBar()} />
      </Shell>,
    );
    expect(
      container.querySelectorAll('.detail-header__mobile-footer'),
    ).toHaveLength(1);
    rerender(
      <Shell>
        <p>another route</p>
      </Shell>,
    );
    expect(container.querySelector('.detail-header__mobile-footer')).toBeNull();
    expect(
      container.querySelector('.detail-footer-slot')?.childElementCount,
    ).toBe(0);
  });

  test('a header without a footer puts nothing in the slot', () => {
    const { container } = render(
      <Shell>
        <DetailHeader title="Support Agent" />
      </Shell>,
    );
    expect(
      container.querySelector('.detail-footer-slot')?.childElementCount,
    ).toBe(0);
  });

  test('the slot follows a surface that hides the route', () => {
    const { container } = render(<DetailFooterSlot hidden />);
    const slot = container.querySelector<HTMLElement>('.detail-footer-slot');
    expect(slot?.hasAttribute('inert')).toBe(true);
    expect(slot?.getAttribute('aria-hidden')).toBe('true');
    expect(slot?.style.visibility).toBe('hidden');
  });
});

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the editor’s mobile Save bar, in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });
    afterEach(cleanup);

    test('a select scrolled across the bar is not a target under Cancel or Save', async () => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      try {
        const page = await context.newPage();
        await page.setContent(
          `<style>${css}
            html, body, #root { height: 100%; margin: 0 }
            #root { display: flex; flex-direction: column }
          </style><div id="root">${editorMarkup()}</div>`,
        );
        // Put the select's lower edge 20px under the bar's top.
        const protrusion = await page.evaluate(() => {
          const view = document.querySelector('.content-view') as HTMLElement;
          const select = document.getElementById('provider') as HTMLElement;
          const bar = document.querySelector(
            '.detail-header__mobile-footer',
          ) as HTMLElement;
          view.scrollTop +=
            select.getBoundingClientRect().bottom -
            (bar.getBoundingClientRect().top + 20);
          return (
            select.getBoundingClientRect().bottom -
            bar.getBoundingClientRect().top
          );
        });
        // The select is in the part of the scroll range that matters: with the
        // bar not clipping the scroll region it would sit under the bar.
        expect(
          await page.locator('.detail-header__mobile-footer button').count(),
        ).toBe(2);
        // The bar is outside the route outlet whose scrollport ends at it.
        expect(
          await page
            .locator('.content-view .detail-header__mobile-footer')
            .count(),
        ).toBe(0);
        const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
        // Cancel and Save are pressable: no clipping ancestor hides them.
        expect(audit.unreachable).toEqual([]);
        const pairs = audit.overlapPairs.filter(
          (pair) =>
            `${pair.firstAnchor} ${pair.secondAnchor}`.includes('editor-btn') &&
            `${pair.firstAnchor} ${pair.secondAnchor}`.includes('select'),
        );
        expect(
          pairs,
          `select protrudes ${protrusion}px past the bar's top`,
        ).toEqual([]);
        // The bar and the scrollport meet: the scrollport ends at the bar.
        const [viewBottom, barTop] = await page.evaluate(() => [
          (
            document.querySelector('.content-view') as HTMLElement
          ).getBoundingClientRect().bottom,
          (
            document.querySelector(
              '.detail-header__mobile-footer',
            ) as HTMLElement
          ).getBoundingClientRect().top,
        ]);
        expect(viewBottom).toBeLessThanOrEqual(barTop + 0.5);
      } finally {
        await context.close();
      }
    }, 120_000);

    test('the portaled editor pane ends at the bar, and its select scrolled across it is no target under Save', async () => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      try {
        const page = await context.newPage();
        await page.setContent(
          `<style>${css}
            html, body, #root { height: 100%; margin: 0 }
            #root { display: flex; flex-direction: column }
            /* The dock the real shell mounts below the pane, 53px at 390px. */
            :root { --dock-slot-size: 53px }
          </style><div id="root">${portaledEditorMarkup()}</div>`,
        );
        // The sheet's entrance animates a transform, which is the bar's containing
        // block while it runs; measure the settled layout.
        await page.evaluate(() =>
          Promise.all(
            document.getAnimations().map((animation) => animation.finished),
          ),
        );
        // Scroll the form's own scroller until the select's lower edge is 20px
        // below the bar's top: where it would sit under the bar.
        const geometry = await page.evaluate(() => {
          const body = document.querySelector(
            '.agent-inline-editor__body',
          ) as HTMLElement;
          const select = document.getElementById('provider') as HTMLElement;
          const bar = document.querySelector(
            '.detail-header__mobile-footer',
          ) as HTMLElement;
          const pane = document.querySelector(
            '.split-pane__right',
          ) as HTMLElement;
          body.scrollTop +=
            select.getBoundingClientRect().bottom -
            (bar.getBoundingClientRect().top + 20);
          return {
            paneBottom: pane.getBoundingClientRect().bottom,
            barTop: bar.getBoundingClientRect().top,
            position: getComputedStyle(pane).position,
          };
        });
        expect(geometry.position).toBe('fixed');
        expect(
          await page
            .locator('.split-pane__right .detail-header__mobile-footer')
            .count(),
        ).toBe(0);
        // The pane and the bar meet: the pane's scroller ends at the bar.
        expect(geometry.paneBottom).toBeLessThanOrEqual(geometry.barTop + 0.5);
        const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
        // The bar is a fixed box beside a fixed pane: pressable, so audited.
        expect(audit.unreachable).toEqual([]);
        const pairs = audit.overlapPairs.filter(
          (pair) =>
            `${pair.firstAnchor} ${pair.secondAnchor}`.includes('editor-btn') &&
            `${pair.firstAnchor} ${pair.secondAnchor}`.includes('select'),
        );
        expect(pairs).toEqual([]);
        // And the buttons really receive the press.
        const received = await page.evaluate(() =>
          Array.from(
            document.querySelectorAll('.detail-header__mobile-footer button'),
          ).map((button) => {
            const box = button.getBoundingClientRect();
            return (
              document.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
              ) === button
            );
          }),
        );
        expect(received).toEqual([true, true]);
      } finally {
        await context.close();
      }
    }, 120_000);
  },
);
