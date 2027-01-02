import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { expectNothingMoves } from '../../../tests/helpers/no-movement';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const SHORT = 'Another device changed it';
const LONG =
  'This setting is managed by your organization for every Station in it, and it can only be changed by the person who looks after the policy.';
const RAW = 'spawn /usr/local/bin/reports ENOENT';

/** Every kind of place that shows how a write ended, with its real styles. */
const fixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {PageRow} from './src-ui/src/components/PageRow';
  import {SettledOutcome} from './src-ui/src/components/SettledOutcome';
  import {Toggle} from './src-ui/src/components/Toggle';
  const states = {
    idle: {kind: 'idle'},
    short: {kind: 'refused', said: ${JSON.stringify(SHORT)}, retryable: true},
    long: {kind: 'refused', said: ${JSON.stringify(LONG)}, retryable: false},
    raw: {kind: 'refused', said: ${JSON.stringify(RAW)}, retryable: true},
    slow: {kind: 'saving', slow: true, stationAway: true},
  };
  function Page() {
    const [state, setState] = useState({kind: 'idle'});
    window.end = (name) => setState(states[name]);
    const outcome = <SettledOutcome state={state} onRetry={() => {}} />;
    const over = <SettledOutcome dismissible state={state} onRetry={() => {}} />;
    return <main style={{padding: 16}}>
      <header className="page__header" data-host="header">
        <div className="page__header-text"><h1 className="page__title">Release notes writer</h1></div>
        <div className="page__actions"><button className="button">Save</button>{over}</div>
      </header>
      <p>The first line of the page</p>
      <section className="settings__section"><div className="page-section__body">
        <PageRow data-host title="Back and Forward" description="Move between recently visited pages from the desktop toolbar."
          outcome={state.kind === 'idle' ? undefined : outcome} control={<Toggle checked={false} label="Back and Forward" onChange={() => {}} />} id="switch" />
        <PageRow title="Ops Cockpit" description="Show work lanes." control={<Toggle checked={false} label="Ops Cockpit" onChange={() => {}} />} />
      </div></section>
      <PageRow id="server" title="Reports" onSelect={() => {}} description="Reads the reports." status="Off" statusPlacement="label"
        outcome={state.kind === 'idle' ? null : over} control={<button className="button">Turn on</button>}><p className="page-row__facts">No agents yet</p></PageRow>
      <PageRow title="Calendar" onSelect={() => {}} description="Reads the calendar." />
      <ul className="discover__grid"><li className="discover__card" id="card">
        <div className="discover__card-head"><h3 className="discover__card-name">Board</h3></div>
        <p className="discover__card-description">Plan work on a board and follow what each agent does.</p>
        <p className="discover__card-kind">What it includes is shown when you review it.</p>
        <div className="discover__card-footer">{state.kind === 'idle' ? null : over}<span className="discover__trust">Runs in Station's window</span>
          <div className="discover__card-actions"><button className="button">Review</button></div></div>
      </li></ul>
      <p>The last line</p>
    </main>;
  }
  createRoot(document.getElementById('root')).render(<Page />);
`;

/** As tall as the fonts of other systems: its letters reach out of a line. */
const TALL =
  '@font-face { font-family: Tall; src: local("Verdana"), local("DejaVu Sans"); ascent-override: 110%; descent-override: 40%; } * { font-family: Tall, sans-serif !important; }';

async function open(width: number, tall = false) {
  const view = await scrollBrowserFixture(fixture, [], {
    viewport: { width, height: 1100 },
    reducedMotion: 'reduce',
  });
  for (const sheet of [
    'index.css',
    'components/page-frame/page-frame.css',
    'views/page-layout.css',
    'views/SettingsView.css',
    'views/apps/AppsView.css',
  ])
    await view.page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src', sheet)),
    });
  if (tall) await view.page.addStyleTag({ content: TALL });
  return {
    ...view,
    end: (name: string) =>
      view.page.evaluate(
        (state) => (window as unknown as { end(s: string): void }).end(state),
        name,
      ),
  };
}

const PLACES = ['.page__actions', '#switch', '#server', '#card'];

for (const width of [390, 1440]) {
  test(`how a write ended moves nothing at ${width}px, whatever it says`, async () => {
    const { page, browser, errors, end } = await open(width);
    try {
      for (const [name, says] of [
        ['slow', 'isn’t answering right now'],
        ['short', `Not saved: ${SHORT}.`],
        ['long', 'Not saved: This setting is managed'],
        ['raw', 'Not saved.'],
      ] as const) {
        // Each comes to a page without one, as it does for a person.
        await end('idle');
        await expect
          .poll(() => page.locator('.settled-outcome [data-tone]').count())
          .toBe(0);
        await expectNothingMoves(page, {
          control: page.locator('#switch .page-row__label'),
          action: () => end(name),
          // The box that shows it: a cut text itself reaches further down.
          message: page
            .locator('#switch .attached-notice__text')
            .filter({ hasText: says }),
        });
        for (const place of PLACES) {
          const strip = page.locator(`${place} .attached-notice__strip`);
          const seen = await strip.evaluate((element, at) => {
            const text = element.querySelector('.attached-notice__text');
            const own = element
              .closest(at)
              ?.querySelectorAll(
                'button:not(.attached-notice *), [role="switch"]',
              );
            const box = element.getBoundingClientRect();
            const line = Number.parseFloat(getComputedStyle(element).fontSize);
            return {
              lines: Math.round(
                (text?.getBoundingClientRect().height ?? 0) / (line * 1.2),
              ),
              inside:
                box.left >= 0 &&
                box.right <= document.documentElement.clientWidth,
              covers: [...(own ?? [])].filter((control) => {
                const other = control.getBoundingClientRect();
                return (
                  Math.min(box.bottom, other.bottom) -
                    Math.max(box.top, other.top) >
                    2 &&
                  Math.min(box.right, other.right) -
                    Math.max(box.left, other.left) >
                    2
                );
              }).length,
            };
          }, place);
          expect(seen, `${name} in ${place}`).toMatchObject({
            inside: true,
            covers: 0,
          });
          expect(seen.lines, `${name} in ${place}`).toBeLessThanOrEqual(2);
          // It keeps clear of the next row's title.
          if (place === '#switch' || place === '#server')
            expect(
              await strip.evaluate((element, at) => {
                const next = document
                  .querySelector(at)
                  ?.nextElementSibling?.querySelector('.page-row__label');
                return (
                  (next?.getBoundingClientRect().top ?? 0) -
                  element.getBoundingClientRect().bottom
                );
              }, place),
              `${name} in ${place}`,
            ).toBeGreaterThanOrEqual(3.9);
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  for (const tall of [false, true])
    test(`the reason is in the sentence at ${width}px${tall ? ' in a tall font' : ''}, a technical one behind Details, and red has no second try`, async () => {
      const { page, browser, end } = await open(width, tall);
      try {
        const row = page.locator('#switch');
        await end('short');
        await row.getByText(`Not saved: ${SHORT}.`).waitFor();
        expect(await row.locator('[data-tone="warning"]').count()).toBe(1);
        expect(
          await row.getByRole('button', { name: 'Save again' }).count(),
        ).toBe(1);
        expect(await row.getByRole('button', { name: 'Details' }).count()).toBe(
          0,
        );

        await end('raw');
        await row.getByText('Not saved.', { exact: true }).waitFor();
        expect(await row.getByText(RAW).count()).toBe(0);
        await expectNothingMoves(page, {
          control: row,
          action: () => row.getByRole('button', { name: 'Details' }).click(),
          message: row.getByText(RAW),
        });
        await row.getByRole('button', { name: 'Less' }).click();
        await expect.poll(() => row.getByText(RAW).count()).toBe(0);

        await end('long');
        await row.getByText('Not saved: This setting').waitFor();
        expect(await row.locator('[data-tone="danger"]').count()).toBe(1);
        expect(
          await row.getByRole('button', { name: 'Save again' }).count(),
        ).toBe(0);
        // It is cut after two lines on a phone, and whole behind Details.
        if (width === 390) {
          await row.getByRole('button', { name: 'Details' }).click();
          await expect
            .poll(() =>
              row
                .locator('.attached-notice__text')
                .evaluate((text) => text.scrollHeight <= text.clientHeight + 6),
            )
            .toBe(true);
        }
      } finally {
        await browser.close();
      }
    });
}
