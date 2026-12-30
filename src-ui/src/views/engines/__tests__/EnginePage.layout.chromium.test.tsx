/**
 * @vitest-environment jsdom
 *
 * The engine page's layout, in a real engine at both widths: jsdom resolves no
 * layout, so the shared columns, the Runs through controls and the Advanced
 * disclosure are put into Chromium with the cascade-resolved app stylesheet and
 * measured. Desktop puts Details beside the main column; a phone stacks it
 * under, with nothing scrolling sideways and every target 44px tall.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import { PageSection } from '../../../components/PageSection';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../../../index.css',
  '../../page-layout.css',
  '../../EngineAccountOverview.css',
  '../EngineRunsThrough.css',
  '../EnginePage.css',
  '../EnginesPage.css',
  '../EngineAbout.css',
  '../../../components/DisclosureToggle.css',
  '../../../components/engine-sign-in/EngineSignInPanel.css',
  '../../../components/engine-install/EngineInstallTerminal.css',
  '../../providers/ProviderPage.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const MARKUP = `
<div class="engine-page" id="page">
  <div class="page-columns" id="columns">
    <div class="page-columns__main" id="main">
      <section class="page-section" id="callout"><div class="page-section__body"><p>Check failed</p></div></section>
      <section class="page-section engine-runs-through" id="runs">
        <div class="page-section__body"><p class="page-section__title">Runs through</p>
          <div class="engine-runs-through__controls" id="controls">
            <div><label class="editor-label" for="p">Provider</label><select id="p" class="editor-input"><option>Claude Code's own</option></select></div>
            <div><label class="editor-label" for="a">Account</label><select id="a" class="editor-input"><option>Personal Max</option></select></div>
          </div>
        </div>
      </section>
      ${renderToStaticMarkup(
        <PageSection
          id="account"
          title="Account"
          actions={
            <a
              className="inline-link engine-account-card__all"
              href="#accounts"
            >
              All accounts
            </a>
          }
        >
          <div className="engine-account-overview" />
        </PageSection>,
      )}
      <section class="page-section" id="activity"><h2>Activity</h2></section>
      <section class="page-section" id="signin">
        <div class="page-section__header"><div class="page-section__heading"><p class="page-section__title">Sign-in</p></div></div>
        <div class="page-section__body"><div class="engine-sign-in engine-sign-in--section" id="signin-body"><small>Engine refused a chat because it needs a sign-in.</small></div></div>
      </section>
      <div class="engine-install-output page-disclosure" id="installer"><button type="button" class="disclosure-toggle" aria-expanded="false" id="installer-toggle"><span class="disclosure-toggle__label">What the installer printed</span></button></div>
      <section class="page-section" id="models"><h2>Models</h2></section>
      <section class="page-section" id="tools"><h2>Station tools</h2></section>
      <section class="page-section" id="about">
        <div class="page-section__body"><div class="engine-about"><p class="page-section__title engine-about__title"><button type="button" class="disclosure-toggle" aria-expanded="false" id="about-toggle"><span class="disclosure-toggle__label">About Cursor · 4 of 6 features · 2 safety notes</span></button></p></div></div>
      </section>
      <div class="page-disclosure" id="advanced"><button type="button" class="disclosure-toggle" aria-expanded="false" id="summary"><span class="disclosure-toggle__label">Advanced</span></button></div>
      <div class="page-disclosure provider-page__technical" id="technical"><button type="button" class="disclosure-toggle" aria-expanded="true" id="technical-toggle"><span class="disclosure-toggle__label">Technical detail</span></button><pre class="provider-page__raw" id="technical-body">Check: failed</pre></div>
    </div>
    <aside class="page-columns__aside" id="aside">
      <section class="page-section" id="details">
        <div class="page-section__body"><p class="page-section__title">Details</p><dl class="page-facts"><dt>Sign-in</dt><dd>Claude Code's own, on Test Host</dd><dt>Models</dt><dd>3 · live</dd></dl></div>
      </section>
      <section class="page-section" id="accounts-run-out"><h2>When an account runs out</h2></section>
    </aside>
  </div>
</div>
<span class="engines-page__fixes"><a class="inline-link engines-page__why" href="#details">See why</a></span>`;

async function measure(width: number, height: number) {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({ viewport: { width, height } })
    ).newPage();
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
    );
    return await page.evaluate(() => {
      const box = (selector: string) =>
        (
          document.querySelector(selector) as HTMLElement
        ).getBoundingClientRect();
      const account = document.querySelector(
        '#account .engine-account-overview',
      );
      if (!account) throw new Error('Missing account card');
      const emptyAccountHeight = box('#account .page-section__body').height;
      const input = document.createElement('input');
      account.append(input);
      const accountInputHeight = input.getBoundingClientRect().height;
      input.remove();
      const main = box('#main');
      const aside = box('#aside');
      const controls = Array.from(
        document.querySelectorAll('#controls > div'),
      ).map((element) => element.getBoundingClientRect());
      document.documentElement.style.setProperty('--st-font-scale', '0.9');
      const why = box('.engines-page__why');
      document.documentElement.style.removeProperty('--st-font-scale');
      return {
        emptyAccountHeight,
        accountInputHeight,
        accountsLinkHeight: box('.engine-account-card__all').height,
        repairTarget: Math.min(why.width, why.height),
        sideBySide: aside.left >= main.right - 1 && aside.top < main.bottom,
        stacked: aside.top >= main.bottom - 1,
        asideWidth: aside.width,
        mainLeft: main.left,
        sidewaysScroll:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
        selectsStack: controls[1].top >= controls[0].bottom - 1,
        selectsShareARow: Math.abs(controls[1].top - controls[0].top) < 2,
        summaryHeight: box('#summary').height,
        installerToggleHeight: box('#installer-toggle').height,
        installerToggleSize: parseFloat(
          getComputedStyle(
            document.querySelector('#installer-toggle') as Element,
          ).fontSize,
        ),
        // Provider's Technical detail keeps its own, closer toggle-to-body gap.
        technicalGap:
          box('#technical-body').top - box('#technical-toggle').bottom,
        aboutHeadingSize: parseFloat(
          getComputedStyle(document.querySelector('#about-toggle') as Element)
            .fontSize,
        ),
        runsTitleSize: parseFloat(
          getComputedStyle(
            document.querySelector('#runs .page-section__title') as Element,
          ).fontSize,
        ),
        columnGap: parseFloat(
          getComputedStyle(document.querySelector('#main') as Element).rowGap,
        ),
        // The vertical gaps between the cards of a failing engine: callout,
        // Sign-in, the install steps, About and Advanced, in reading order.
        cardGaps: [
          box('#account').top - box('#runs').bottom,
          box('#activity').top - box('#account').bottom,
          box('#signin').top - box('#activity').bottom,
          box('#installer').top - box('#signin').bottom,
          box('#models').top - box('#installer').bottom,
          box('#tools').top - box('#models').bottom,
          box('#about').top - box('#tools').bottom,
          box('#advanced').top - box('#about').bottom,
        ],
        asideGap: parseFloat(
          getComputedStyle(document.querySelector('#aside') as Element).rowGap,
        ),
        asideCardGap: box('#accounts-run-out').top - box('#details').bottom,
        signInCard: (() => {
          const style = getComputedStyle(
            document.querySelector('#signin-body') as Element,
          );
          return {
            margin:
              parseFloat(style.marginTop) + parseFloat(style.marginBottom),
            border: parseFloat(style.borderTopWidth),
            padding: parseFloat(style.paddingTop),
          };
        })(),
        advancedToggleSize: parseFloat(
          getComputedStyle(document.querySelector('#summary') as Element)
            .fontSize,
        ),
        advancedToggleWeight: getComputedStyle(
          document.querySelector('#summary') as Element,
        ).fontWeight,
        labelSize: parseFloat(
          getComputedStyle(document.querySelector('label') as Element).fontSize,
        ),
        labelTransform: getComputedStyle(
          document.querySelector('label') as Element,
        ).textTransform,
      };
    });
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)(
  'the engine page layout in a real engine',
  () => {
    test('at 1440px Details sits beside the main column, the selects share a row, and labels are sentence case', async () => {
      const desktop = await measure(1440, 900);
      expect(desktop.sideBySide).toBe(true);
      expect(desktop.asideWidth).toBeLessThanOrEqual(24 * 16 + 1);
      expect(desktop.selectsShareARow).toBe(true);
      expect(desktop.sidewaysScroll).toBe(false);
      // Not the kit's uppercase mono field label.
      expect(desktop.labelTransform).toBe('none');
    });

    test('the cards of a failing engine sit one column gap apart, and the Sign-in section draws no card of its own', async () => {
      const desktop = await measure(1440, 900);
      expect(desktop.emptyAccountHeight).toBe(0);
      expect(desktop.accountInputHeight).toBeGreaterThanOrEqual(44);
      expect(desktop.columnGap).toBeGreaterThan(0);
      for (const gap of desktop.cardGaps)
        expect(Math.abs(gap - desktop.columnGap)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(desktop.asideCardGap - desktop.asideGap),
      ).toBeLessThanOrEqual(1);
      expect(desktop.signInCard).toEqual({ margin: 0, border: 0, padding: 0 });
    });

    test('the About toggle is a section title like its neighbours, and Advanced is the same page-size toggle', async () => {
      const desktop = await measure(1440, 900);
      expect(desktop.aboutHeadingSize).toBe(desktop.runsTitleSize);
      expect(desktop.advancedToggleSize).toBeGreaterThanOrEqual(14);
      expect(Number(desktop.advancedToggleWeight)).toBeGreaterThanOrEqual(600);
    });

    test('the installer output toggle is the page-size disclosure, and Providers’ Technical detail keeps its 8px gap to the body at both widths', async () => {
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
      ] as const) {
        const view = await measure(width, height);
        expect(view.installerToggleSize).toBeGreaterThanOrEqual(14);
        expect(view.technicalGap).toBe(8);
      }
    });

    test('at 390px the columns stack with Details under, the selects stack, nothing scrolls sideways and Advanced is a 44px target', async () => {
      const phone = await measure(390, 844);
      expect(phone.emptyAccountHeight).toBe(0);
      expect(phone.accountInputHeight).toBeGreaterThanOrEqual(44);
      expect(phone.accountsLinkHeight).toBeGreaterThanOrEqual(44);
      expect(phone.stacked).toBe(true);
      expect(phone.sideBySide).toBe(false);
      expect(phone.selectsStack).toBe(true);
      expect(phone.sidewaysScroll).toBe(false);
      expect(phone.summaryHeight).toBeGreaterThanOrEqual(44);
      expect(phone.repairTarget).toBeGreaterThanOrEqual(44);
      // "What the installer printed" is a page disclosure too: 44px, not 17.
      expect(phone.installerToggleHeight).toBeGreaterThanOrEqual(44);
      // The cards start at the header's own edge, not 40px in.
      expect(phone.mainLeft).toBeLessThanOrEqual(16);
      expect(phone.labelSize).toBeGreaterThanOrEqual(12);
    });
  },
);
