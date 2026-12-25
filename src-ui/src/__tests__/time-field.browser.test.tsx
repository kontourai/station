import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {Field, Input} from '@kontourai/ui/react';
  import './src-ui/src/components/control-surfaces.css';
  import {Dialog} from './src-ui/src/components/Dialog';
  import {TimeField} from './src-ui/src/components/TimeField';
  function Form() {
    const [open, setOpen] = useState(true);
    const [value, setValue] = useState('22:00');
    return open && <Dialog title="Quiet hours" onClose={() => setOpen(false)}>
      <Field label="Name" htmlFor="name"><Input id="name" defaultValue="Night" /></Field>
      <Field label="Start" htmlFor="start">
        <TimeField id="start" value={value} onChange={setValue}
          refuse={(next) => next === '07:00' ? 'Start and end are the same.' : undefined} />
      </Field>
      <output>{value}</output>
    </Dialog>;
  }
  createRoot(document.getElementById('root')).render(<Form />);
`;

async function mount(options: Parameters<typeof scrollBrowserFixture>[2]) {
  const view = await scrollBrowserFixture(fixture, [], {
    locale: 'en-US',
    ...options,
  });
  await view.page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  return { ...view, saved: () => view.page.locator('output').textContent() };
}

test('a time can be typed or picked, and only a real time is kept', async () => {
  const { page, browser, errors, saved } = await mount({
    viewport: { width: 1440, height: 900 },
  });
  try {
    const field = page.getByRole('combobox', { name: 'Start' });
    expect(await field.inputValue()).toBe('10:00 PM');
    await field.click();
    // The list opens where the time already is.
    await expect
      .poll(() =>
        page.getByRole('option', { name: '10:00 PM' }).evaluate((option) => {
          const box = option.getBoundingClientRect();
          return option.contains(
            document.elementFromPoint(box.x + 5, box.y + box.height / 2),
          );
        }),
      )
      .toBe(true);

    // Key by key: an unfinished time is not called a mistake on the way.
    for (const key of ['8', ':', '1', '5']) {
      await page.keyboard.press(key === ':' ? 'Shift+Semicolon' : key);
      expect(await field.getAttribute('aria-invalid')).toBeNull();
    }
    expect(await field.inputValue()).toBe('8:15');
    expect(await saved()).toBe('22:00');
    // The list shows the typed time itself, not a neighbour Enter won't take.
    expect(
      await page.locator('[role="option"][aria-selected="true"]').textContent(),
    ).toBe('8:15 AM');
    await page.keyboard.press('Enter');
    expect(await saved()).toBe('08:15');
    expect(await field.inputValue()).toBe('8:15 AM');

    await field.click();
    await page.keyboard.type('noon');
    await page.getByText('Try 8:15 AM or 14:00').waitFor();
    // Escape drops the text and the hint, not the dialog.
    await page.keyboard.press('Escape');
    expect(await field.inputValue()).toBe('8:15 AM');
    expect(await page.getByRole('dialog').count()).toBe(1);

    await field.click();
    await page.keyboard.type('7:00');
    await page.getByText('Start and end are the same.').waitFor();
    await page.keyboard.press('Tab');
    expect(await saved()).toBe('08:15');

    await field.click();
    await page.getByRole('option', { name: '9:30 PM' }).click();
    expect(await saved()).toBe('21:30');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a finger gets the phone’s own picker behind a Station field', async () => {
  const { page, browser, errors, saved } = await mount({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const native = page.locator('#start');
    expect(await native.getAttribute('type')).toBe('time');
    const look = (selector: string) =>
      page.locator(selector).evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          height: element.getBoundingClientRect().height,
          font: style.fontSize,
          border: style.borderColor,
          background: style.backgroundColor,
        };
      });
    // Both fade their border in; compare them once that is over.
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map(({ finished }) => finished)),
    );
    expect(await look('.picker-field__face')).toEqual(await look('#name'));
    expect(await page.locator('.picker-field__face').textContent()).toBe(
      '10:00 PM',
    );
    await native.fill('06:45');
    expect(await saved()).toBe('06:45');
    expect(await page.locator('.picker-field__face').textContent()).toBe(
      '6:45 AM',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
