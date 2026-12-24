import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { expectNothingMoves } from '../../../tests/helpers/no-movement';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const LONG =
  'Die Verbindung zu dieser Station konnte nicht wiederhergestellt werden. Ihre Nachricht bleibt erhalten.';
const fixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {ErrorState} from './src-ui/src/components/state';
  import {AttachedNotice} from './src-ui/src/components/state/AttachedNotice';
  function Page() {
    const [tries, setTries] = useState(0);
    const [text, setText] = useState("Can't connect. Your message is kept.");
    const [pushes, setPushes] = useState(false);
    const notice = tries ? {tone: 'warning', text, attempt: tries,
      action: {label: 'Try again', onClick: () => setTries(tries + 1)}, onDismiss: () => setTries(0)} : null;
    return <main style={{padding: 16}}>
      <h1>Home</h1>
      <div id="box">
        <button id="start" onClick={() => setTries(tries + 1)}>Start</button>
        <AttachedNotice notice={notice}><button id="runs">Runs on Studio</button></AttachedNotice>
        <div id="old">{pushes && <ErrorState variant="compact" title="It failed" />}</div>
      </div>
      <p id="below">Recent work</p>
      <button id="long" onClick={() => setText(${JSON.stringify(LONG)})}>Long</button>
      <button id="push" onClick={() => setPushes(true)}>Push</button>
      <div style={{height: 1600}} />
      <button id="far" onClick={() => setTries(tries + 1)}>Far</button>
    </main>;
  }
  createRoot(document.getElementById('root')).render(<Page />);
`;

async function mount(options = {}) {
  const view = await scrollBrowserFixture(fixture, [], options);
  await view.page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  await view.page.evaluate(() =>
    Promise.all(document.getAnimations().map((fade) => fade.finished)),
  );
  return view;
}

for (const width of [390, 1440])
  test(`a notice takes over its line at ${width}px and moves nothing`, async () => {
    const { page, browser, errors } = await mount({
      viewport: { width, height: 844 },
    });
    try {
      const strip = page.locator('.attached-notice__strip');
      const status = strip.getByRole('status');
      // The region is there, and empty, before anything is said.
      expect(await status.count()).toBe(1);
      await expectNothingMoves(page, {
        control: page.locator('#box'),
        action: () => page.locator('#start').click(),
        message: page.getByText("Can't connect."),
      });
      expect(await status.textContent()).toBe(
        "Can't connect. Your message is kept.",
      );
      // The covered line cannot be reached.
      expect(await page.locator('#runs').isVisible()).toBe(false);
      const text = await strip.evaluate(
        (element) => getComputedStyle(element).fontSize,
      );
      expect(Number.parseFloat(text)).toBeGreaterThanOrEqual(13);
      const press = await page
        .getByRole('button', { name: 'Try again' })
        .boundingBox();
      expect(press?.height).toBeGreaterThanOrEqual(width === 390 ? 44 : 28);
      // One line of text leaves the strip as tall as the line it covers.
      if (width === 1440)
        expect(
          await strip.evaluate(
            (element) =>
              element.getBoundingClientRect().height -
              (element.parentElement?.getBoundingClientRect().height ?? 0),
          ),
        ).toBe(0);

      // The pointer does not repaint the buttons on the tint.
      for (const name of ['Try again', 'Dismiss']) {
        const button = page.getByRole('button', { name });
        const paint = () =>
          button.evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.color, style.backgroundColor, style.borderTopColor];
          });
        await page.mouse.move(0, 0);
        const resting = await paint();
        await button.hover();
        await page.waitForTimeout(300);
        expect(await paint(), name).toEqual(resting);
      }

      // The same failure again is seen and read out, without moving either.
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect
        .poll(() => status.textContent())
        .toBe("Can't connect. Your message is kept. Tried 2 times.");

      await page.getByRole('button', { name: 'Dismiss' }).click();
      await expect.poll(() => page.locator('#runs').isVisible()).toBe(true);
      expect(await status.textContent()).toBe('');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

// Verdana stands in for the wider fonts of other systems and languages.
for (const font of ['', 'Verdana'])
  test(`a long text at 200% is whole and lies over its neighbours${font && `, in ${font}`}`, async () => {
    const { page, browser } = await mount({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    try {
      await page.evaluate(() => {
        document.documentElement.style.setProperty('zoom', '2');
      });
      if (font)
        await page.addStyleTag({
          content: `* { font-family: ${font} !important; }`,
        });
      await page.locator('#long').click();
      await expectNothingMoves(page, {
        control: page.locator('#box'),
        action: () => page.locator('#start').click(),
        message: page.getByText('Ihre Nachricht bleibt erhalten.'),
      });
      const strip = await page
        .locator('.attached-notice__strip')
        .evaluate((element) => ({
          cut: element.scrollHeight > element.clientHeight + 1,
          wide: element.scrollWidth > element.clientWidth + 1,
          grown:
            element.getBoundingClientRect().height >
            (element.parentElement?.getBoundingClientRect().height ?? 0),
          moving: element.getAnimations({ subtree: true }).length,
          // The buttons go under the text before they squeeze it to a sliver.
          readable:
            element
              .querySelector('.attached-notice__text')!
              .getBoundingClientRect().width >
            element.getBoundingClientRect().width / 2,
        }));
      expect(strip).toEqual({
        cut: false,
        wide: false,
        grown: true,
        moving: 0,
        readable: true,
      });
    } finally {
      await browser.close();
    }
  });

test('an answer out of view is brought into view', async () => {
  const { page, browser } = await mount({
    viewport: { width: 1440, height: 844 },
  });
  try {
    await page.locator('#far').click();
    await expect
      .poll(() =>
        page
          .locator('.attached-notice__strip')
          .evaluate((element) => element.getBoundingClientRect().top >= 0),
      )
      .toBe(true);
  } finally {
    await browser.close();
  }
});

test('the movement check refuses a block that pushes', async () => {
  const { page, browser } = await mount({
    viewport: { width: 1440, height: 844 },
  });
  try {
    await expect(
      expectNothingMoves(page, {
        control: page.locator('#box'),
        action: () => page.locator('#push').click(),
        message: page.getByText('It failed'),
      }),
    ).rejects.toThrow(/"Recent work" moved 0px across, \d+px down/);
  } finally {
    await browser.close();
  }
});
