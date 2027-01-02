import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { expectNothingMoves } from '../../../tests/helpers/no-movement';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const ONE = 'Not saved.';
const THREE =
  'The name wasn’t saved. Could not reach Station. Check the connection, then try again. Your text is kept here until it is saved.';

/** The real control with a save that Station never answers. */
const stationSdk: Plugin = {
  name: 'station-name-sdk',
  setup(builder) {
    builder.onResolve(
      { filter: /^@kontourai\/station-sdk$/ },
      ({ importer }) =>
        importer.endsWith('StationNameControl.tsx')
          ? { path: 'sdk', namespace: 'station-name-sdk' }
          : undefined,
    );
    builder.onLoad({ filter: /.*/, namespace: 'station-name-sdk' }, () => ({
      resolveDir: resolve(import.meta.dirname),
      contents: `
        import {useState} from 'react';
        export const useConfigQuery = () => ({isError: false});
        export const useConfigProvenanceQuery = () => ({data: {}});
        export const useUpdateConfigMutation = () => {
          const [error, setError] = useState(null);
          return {isPending: false, isError: error !== null, error,
            mutate: () => setError(new TypeError('Failed to fetch'))};
        };`,
    }));
  },
};

/** One of each kind of place, always with a control close by. */
const fixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {PageRow} from './src-ui/src/components/PageRow';
  import {AttachedNotice} from './src-ui/src/components/state/AttachedNotice';
  import {StationNameControl} from './src-ui/src/views/settings/StationNameControl';
  function Page() {
    const [text, setText] = useState('');
    window.say = setText;
    const notice = text ? {tone: 'warning', text, attempt: 1} : null;
    const more = notice && {...notice, action: {label: 'Try again', onClick() {}}, onDismiss() {}};
    const next = <button className="button" data-next>Next</button>;
    return <QueryClientProvider client={new QueryClient()}><main style={{padding: 16}}>
      <h1>Settings</h1>
      <div data-place="name"><StationNameControl currentName="Studio" /></div>
      <div data-place="line" style={{marginTop: 24}}><input aria-label="Folder" />
        <AttachedNotice notice={notice}><p className="field__hint">A short hint</p></AttachedNotice>{next}</div>
      <div data-place="line-actions" style={{marginTop: 24}}><input aria-label="Vault" />
        <AttachedNotice notice={more}><p className="field__hint">A short hint</p></AttachedNotice>{next}</div>
      <div data-place="row"><PageRow title="Import" description="Fills choices." notice={notice} control={<button className="button">Import</button>} />{next}</div>
      <div data-place="over" style={{marginTop: 24}}><div style={{position: 'relative', marginBottom: 48}}>
        <button className="button">Turn on</button><AttachedNotice place="over" notice={notice} /></div>{next}</div>
      <div data-place="top" style={{marginTop: 24}}><div style={{marginBottom: 48}}>{next}</div><div style={{position: 'relative'}}>
        <AttachedNotice place="over" side="top" notice={notice} /><button className="button">Send</button></div></div>
      <p>The last line</p>
    </main></QueryClientProvider>;
  }
  createRoot(document.getElementById('root')).render(<Page />);
`;

async function open(width: number) {
  const view = await scrollBrowserFixture(fixture, [stationSdk], {
    viewport: { width, height: 1400 },
    reducedMotion: 'reduce',
    hasTouch: width < 1000,
  });
  for (const sheet of [
    'index.css',
    'components/page-frame/page-frame.css',
    'views/page-layout.css',
    'views/SettingsView.css',
  ])
    await view.page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src', sheet)),
    });
  return view;
}

type View = Awaited<ReturnType<typeof open>>;

/** Every control a notice lies on, and every one whose edge a press misses. */
const covered = (page: View['page']) =>
  page.evaluate(() => {
    const strips = [
      ...document.querySelectorAll('.attached-notice__strip[data-tone]'),
    ];
    const found: string[] = [];
    for (const control of document.querySelectorAll('button, input')) {
      if (control.closest('.attached-notice')) continue;
      const box = control.getBoundingClientRect();
      const name = `${control.closest('[data-place]')?.getAttribute('data-place')}: ${control.textContent || control.getAttribute('aria-label')}`;
      for (const strip of strips) {
        const over = strip.getBoundingClientRect();
        const down =
          Math.min(box.bottom, over.bottom) - Math.max(box.top, over.top);
        if (down > 0.5 && over.left < box.right && over.right > box.left)
          found.push(`${name} is covered by ${down.toFixed(2)}px`);
      }
      for (const y of [box.top + 2, box.bottom - 2]) {
        const hit = document.elementFromPoint(box.left + box.width / 2, y);
        if (!hit || !(control.contains(hit) || hit.contains(control)))
          found.push(`${name} misses a press`);
      }
    }
    return found;
  });

test('with no room at all it keeps every line that its own height holds', async () => {
  const { page, browser } = await scrollBrowserFixture(
    `
    import {createRoot} from 'react-dom/client';
    import {AttachedNotice} from './src-ui/src/components/state/AttachedNotice';
    const notice = {tone: 'warning', text: 'Not moved', detail: 'Another device moved it first.'};
    window.show = () => createRoot(document.getElementById('root')).render(<main style={{padding: 16}}>
      <div style={{position: 'relative'}}><button className="button">Mark done</button>
        <AttachedNotice place="over" notice={notice} /></div>
      <button className="button" style={{marginTop: 8}}>Next card</button>
    </main>);`,
    [],
    { viewport: { width: 390, height: 844 }, hasTouch: true },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.evaluate(() => (window as unknown as { show(): void }).show());
    const strip = page.locator('.attached-notice__strip[data-tone]');
    await strip.waitFor();
    expect((await strip.boundingBox())?.height).toBe(44);
    expect(
      await strip
        .getByRole('status')
        .evaluate((words) => words.scrollHeight <= words.clientHeight + 6),
    ).toBe(true);
    expect(await strip.getByRole('button', { name: 'Details' }).count()).toBe(
      0,
    );
  } finally {
    await browser.close();
  }
});

for (const width of [320, 390, 1440]) {
  test(`at ${width}px the Station name’s own answer leaves Save name free`, async () => {
    const { page, browser, errors } = await open(width);
    try {
      const place = page.locator('[data-place="name"]');
      await place.locator('input').fill('Lake Camp');
      await expectNothingMoves(page, {
        control: place,
        action: () => place.getByRole('button', { name: 'Save name' }).click(),
        message: place.getByText('Name not saved.'),
      });
      expect(await covered(page)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  for (const [lines, text] of [
    ['one line', ONE],
    ['three lines', THREE],
  ] as const)
    test(`at ${width}px a notice of ${lines} lies on no control`, async () => {
      const { page, browser, errors } = await open(width);
      try {
        const stand = () =>
          page.evaluate(() =>
            [...document.querySelectorAll('button, input, h1, main > p')]
              .filter((element) => !element.closest('.attached-notice'))
              .map((element) => element.getBoundingClientRect().top),
          );
        const before = await stand();
        await page.evaluate(
          (said) => (window as unknown as { say(s: string): void }).say(said),
          text,
        );
        await expect
          .poll(() =>
            page.locator('.attached-notice__strip[data-tone]').count(),
          )
          .toBe(5);
        expect(await stand()).toEqual(before);
        expect(await covered(page)).toEqual([]);
        // What doesn't fit is one press away, and whole.
        for (const strip of await page
          .locator('.attached-notice__strip[data-tone]')
          .all()) {
          const said = strip.getByRole('status');
          const whole = () =>
            said.evaluate(
              (element) => element.scrollHeight <= element.clientHeight + 6,
            );
          const details = strip.getByRole('button', { name: 'Details' });
          // Only a first sentence without other room takes the place of Details.
          const short = await strip.evaluate((element) =>
            element.hasAttribute('data-short'),
          );
          expect(await details.count()).toBe((await whole()) || short ? 0 : 1);
          if (!(await details.count())) continue;
          await details.click();
          expect(await whole()).toBe(true);
          await strip.getByRole('button', { name: 'Less' }).click();
        }
        expect(await covered(page)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });
}
