import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * ChoiceMenu stands in for a native select in a form, so it owes what the
 * select gave: its label, the value in its name, opening on that value, a
 * typed letter, and Escape that leaves the dialog around it open.
 */
const fixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {Field, Input} from '@kontourai/ui/react';
  import './src-ui/src/components/editor-controls.css';
  import './src-ui/src/components/control-surfaces.css';
  import {ChoiceMenu} from './src-ui/src/components/ChoiceMenu';
  import {Dialog} from './src-ui/src/components/Dialog';
  const options = ['Project', 'Parent conversation', 'Station', 'Shared Station']
    .map((label) => ({id: label.toLowerCase(), label}));
  function Form() {
    const [value, setValue] = useState('station');
    const [open, setOpen] = useState(true);
    return open && <Dialog title="Grant" onClose={() => setOpen(false)}>
      <Field label="Scope" htmlFor="scope">
        <ChoiceMenu fieldId="scope" label="Scope" value={value} options={options} onChange={setValue} />
      </Field>
      <Field label="Name" htmlFor="name"><Input id="name" /></Field>
      <Field label="Store" htmlFor="store">
        <ChoiceMenu fieldId="store" label="Store" placeholder="Choose a store" value="" options={options} disabled onChange={() => {}} />
      </Field>
    </Dialog>;
  }
  createRoot(document.getElementById('root')).render(<Form />);
`;

async function mount(options = {}) {
  const view = await scrollBrowserFixture(fixture, [], options);
  await view.page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  // The sheet arrives after the first paint, so colors fade in from none.
  await view.page.evaluate(() =>
    Promise.all(document.getAnimations().map((fade) => fade.finished)),
  );
  return view;
}

test('a form choice works from the keyboard as a native select does', async () => {
  const { page, browser, errors } = await mount({
    viewport: { width: 1440, height: 900 },
  });
  try {
    const trigger = page.locator('#scope');
    const focused = async () =>
      (await page.locator(':focus').textContent())?.trim();
    await expect
      .poll(() => trigger.getAttribute('aria-label'))
      .toBe('Scope, Station');

    expect(
      await trigger.evaluate(
        (element) => (element as HTMLButtonElement).labels[0]?.textContent,
      ),
    ).toBe('Scope');

    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toBe('Station');
    // Repeating one letter steps through its names and wraps; a longer word
    // goes straight to its match.
    await page.keyboard.press('s');
    expect(await focused()).toBe('Shared Station');
    await page.keyboard.press('s');
    expect(await focused()).toBe('Station');
    await page.waitForTimeout(650);
    await page.keyboard.type('parent c');
    expect(await focused()).toBe('Parent conversation');

    await page.keyboard.press('Escape');
    expect(await page.getByRole('menu').count()).toBe(0);
    expect(await page.getByRole('dialog', { name: 'Grant' }).count()).toBe(1);
    expect(await trigger.getAttribute('aria-label')).toBe('Scope, Station');
    expect(
      await trigger.evaluate((element) => element === document.activeElement),
    ).toBe(true);

    await page.keyboard.press('Enter');
    await expect.poll(focused).toBe('Station');
    await page.keyboard.press('Home');
    await page.waitForTimeout(650);
    await page.keyboard.press('Space');
    await expect
      .poll(() => trigger.getAttribute('aria-label'))
      .toBe('Scope, Project');
    expect(
      await trigger.evaluate((element) => element === document.activeElement),
    ).toBe(true);

    const store = page.locator('#store');
    expect(await store.isDisabled()).toBe(true);
    expect(await store.textContent()).toContain('Choose a store');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a form choice matches the inputs beside it and is easy to tap on a phone', async () => {
  const { page, browser, errors } = await mount({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const look = (id: string) =>
      page.locator(id).evaluate((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const text = element.querySelector('.choice-menu__value') ?? element;
        return {
          left: box.left,
          width: box.width,
          height: box.height,
          fontSize: getComputedStyle(text).fontSize,
          radius: style.borderRadius,
          background: style.backgroundColor,
        };
      });
    const choice = await look('#scope');
    expect(choice).toEqual(await look('#name'));
    expect(choice.height).toBeGreaterThanOrEqual(44);

    await page.locator('#scope').tap();
    const rows = page.getByRole('menuitemradio');
    await rows.first().waitFor();
    const menu = await page.getByRole('menu').boundingBox();
    expect(menu?.width).toBeCloseTo(choice.width, 0);
    expect(menu?.x).toBeCloseTo(choice.left, 0);
    for (const row of await rows.all())
      expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await rows.filter({ hasText: 'Parent conversation' }).tap();
    expect(await page.locator('#scope').getAttribute('aria-label')).toBe(
      'Scope, Parent conversation',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
