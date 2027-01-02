import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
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

async function mount(options = {}, contents = fixture, plugins: Plugin[] = []) {
  const view = await scrollBrowserFixture(contents, plugins, options);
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
    const labels = await page.locator('.field__label').evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node);
        return {
          family: style.fontFamily,
          transform: style.textTransform,
          tracking: style.letterSpacing,
          weight: style.fontWeight,
        };
      }),
    );
    const family = await page
      .locator('#name')
      .evaluate((el) => getComputedStyle(el).fontFamily);
    expect(labels).toEqual(
      Array(3).fill({
        family,
        transform: 'none',
        tracking: 'normal',
        weight: '500',
      }),
    );
    const choice = await look('#scope');
    expect(choice).toEqual(await look('#name'));
    expect(Number.parseFloat(choice.fontSize)).toBeGreaterThanOrEqual(16);
    expect(choice.height).toBeGreaterThanOrEqual(44);

    // A phone's Back closes a select's list; it must not take the form along.
    const rows = page.getByRole('menuitemradio');
    await page.locator('#scope').tap();
    await rows.first().waitFor();
    await page.evaluate(() => history.back());
    await rows.first().waitFor({ state: 'detached' });
    expect(await page.getByRole('dialog', { name: 'Grant' }).count()).toBe(1);

    await page.locator('#scope').tap();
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

test('phone filters use the same text size with or without a searchable list', async () => {
  const { page, browser, errors } = await mount(
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    `
      import {createRoot} from 'react-dom/client';
      import {ChoiceMenu} from './src-ui/src/components/ChoiceMenu';
      import {SearchableChoice} from './src-ui/src/components/SearchableChoice';
      const choices = {
        options: [{ id: 'all', label: 'All Projects' }, { id: 'app', label: 'App' }],
        value: 'all', onChange: () => {},
      };
      createRoot(document.getElementById('root')).render(<>
        <SearchableChoice {...choices} label="Project" noun="projects" />
        <ChoiceMenu {...choices} label="Project filter" />
      </>);
    `,
  );
  try {
    const size = (name: string) =>
      page
        .getByRole('button', { name, exact: true })
        .getByText('All Projects')
        .evaluate((value) => getComputedStyle(value).fontSize);
    expect(await size('Project, All Projects')).toBe(
      await size('Project filter, All Projects'),
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

const agentFixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import './src-ui/src/components/control-surfaces.css';
  import {AgentPicker} from './src-ui/src/components/scheduler/AgentPicker';
  import {Dialog} from './src-ui/src/components/Dialog';
  function Form() {
    const [value, setValue] = useState('agent-18');
    return <Dialog title="Review" onClose={() => {}}>
      <AgentPicker id="agent" label="Agent" anyEngine allowUnavailable value={value} onChange={setValue} />
    </Dialog>;
  }
  createRoot(document.getElementById('root')).render(<Form />);
`;
const twentyAgents: Plugin = {
  name: 'twenty-agents',
  setup(builder) {
    builder.onResolve({ filter: /AgentsContext$/ }, () => ({
      path: 'agents',
      namespace: 'twenty-agents',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'twenty-agents' }, () => ({
      contents: `
        const agents = Array.from({length: 20}, (_, i) => ({slug: 'agent-' + i, name: 'Agent ' + i, available: true}));
        export const useAgents = () => agents;
        export const useAgentCatalogRead = () => ({loaded: true, settled: true});
      `,
    }));
  },
};

for (const [device, options] of [
  ['desktop', { viewport: { width: 1440, height: 900 } }],
  [
    'phone',
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  ],
] as const)
  test(`a long agent list opens on the current agent with its filter in view (${device})`, async () => {
    const { page, browser, errors } = await mount(options, agentFixture, [
      twentyAgents,
    ]);
    try {
      await page.locator('#agent').click();
      const list = page.locator('.searchable-choice__options');
      const inView = (selector: string) =>
        page.locator(selector).evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return element.contains(hit);
        });
      await expect.poll(() => list.evaluate((el) => el.scrollTop)).not.toBe(0);
      // A phone sheet is still sliding in when its list has scrolled.
      await expect
        .poll(() => inView('.searchable-choice__option--selected'))
        .toBe(true);
      expect(await inView('.searchable-choice__filter')).toBe(true);

      await page.locator('.searchable-choice__filter').fill('agent 1');
      await expect
        .poll(() => page.locator('.searchable-choice__option').count())
        .toBe(11);
      expect(await list.evaluate((el) => el.scrollTop)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
