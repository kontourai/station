import type { Page } from '@playwright/test';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// jsdom keeps focus on a button that becomes disabled. Browsers drop it, so the
// shared control's focus contract is only proven in one.
const fixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {Button} from './src-ui/src/components/Button';
  import './packages/sdk/src/components/ActionControl.css';
  window.calls = {press: 0, row: 0, submit: 0};
  function Case({title, busyProps, after = {}, children = 'Save', onClick}) {
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState(false);
    window.finish = () => { setBusy(false); setDone(true); };
    return <section aria-label={title} onClick={() => { window.calls.row += 1; }}>
      <button type="button">Before</button>
      <Button {...(busy ? busyProps : done ? after : {})}
        onClick={() => { window.calls.press += 1; setBusy(true); }}>
        {busy && busyProps.label ? busyProps.label : children}
      </Button>
      <button type="button">After</button>
    </section>;
  }
  function Form() {
    const [busy, setBusy] = useState(false);
    window.finish = () => setBusy(false);
    return <form onSubmit={(event) => { event.preventDefault(); window.calls.submit += 1; setBusy(true); }}>
      <input aria-label="Name" />
      <Button type="submit" pending={busy}>Save</Button>
    </form>;
  }
  const cases = {
    pending: <Case title="pending" busyProps={{pending: true, pendingLabel: 'Saving…'}} />,
    both: <Case title="both" busyProps={{pending: true, disabled: true}} />,
    label: <Case title="label" busyProps={{disabled: true, label: 'Saving…'}} />,
    nothingLeft: <Case title="nothingLeft" busyProps={{pending: true}} after={{disabled: true}} />,
    failed: <Case title="failed" busyProps={{pending: true}} after={{outcome: 'failed'}} />,
    worked: <Case title="worked" busyProps={{pending: true}} after={{outcome: 'done'}} />,
    dialog: <div role="dialog" aria-modal="true" aria-label="Rename"><Case title="dialog" busyProps={{pending: true}} /></div>,
    form: <Form />,
  };
  const root = createRoot(document.getElementById('root'));
  window.show = (name) => { window.calls = {press: 0, row: 0, submit: 0}; root.render(<div key={name + Math.random()}>{cases[name]}</div>); };
`;

type Fixture = Window & {
  show(name: string): void;
  finish(): void;
  calls: { press: number; row: number; submit: number };
};
let opened: Awaited<ReturnType<typeof scrollBrowserFixture>>;
let page: Page;
beforeAll(async () => {
  opened = await scrollBrowserFixture(fixture);
  page = opened.page;
}, 60_000);
afterAll(async () => {
  await opened?.browser.close();
});
beforeEach(() => {
  opened.errors.length = 0;
});

const action = () => page.locator('[data-slot="button"]');
const show = async (name: string) => {
  await page.evaluate(
    (next) => (window as unknown as Fixture).show(next),
    name,
  );
  await action().waitFor();
};
const finish = () =>
  page.evaluate(() => (window as unknown as Fixture).finish());
const calls = () => page.evaluate(() => (window as unknown as Fixture).calls);
/** After the browser has had its chance to move focus off an unavailable control. */
const focused = () =>
  page.evaluate(
    () =>
      new Promise<string>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const el = document.activeElement;
            done(
              el?.getAttribute('data-slot') === 'button'
                ? 'the action'
                : (el?.getAttribute('aria-label') ??
                    el?.textContent?.trim().slice(0, 20) ??
                    'nothing'),
            );
          }),
        ),
      ),
  );
const announced = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-action-announcer]')]
      .map((el) => el.textContent)
      .filter(Boolean),
  );

test.each(['pending', 'both', 'label', 'nothingLeft'])(
  'a pressed action keeps keyboard focus from busy to its end (%s)',
  async (name) => {
    await show(name);
    await action().focus();
    await page.keyboard.press('Enter');
    expect(await focused()).toBe('the action');
    expect(await action().getAttribute('aria-disabled')).toBe('true');

    // Unavailable in every way a person can press it, for the row behind it too.
    const before = await calls();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await action().click({ force: true });
    expect(await calls()).toEqual(before);

    await finish();
    expect(await focused()).toBe('the action');
    expect(await action().getAttribute('aria-disabled')).toBe(
      name === 'nothingLeft' ? 'true' : null,
    );
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('After');
    expect(opened.errors).toEqual([]);
  },
);

test('an action never takes focus back from a person who has moved on', async () => {
  await show('pending');
  await action().focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('After');
  // Nobody is on it now, so it is an ordinary unavailable button again.
  expect(await action().isDisabled()).toBe(true);
  expect(await action().getAttribute('disabled')).toBe('');
  await finish();
  expect(await focused()).toBe('After');
  expect(await action().isEnabled()).toBe(true);
});

test('leaving the window and coming back keeps the place', async () => {
  await show('pending');
  await action().focus();
  await page.keyboard.press('Enter');
  // A window losing focus blurs the control but leaves it the active element.
  await action().evaluate((el) => {
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  expect(await focused()).toBe('the action');
  expect(await action().getAttribute('disabled')).toBe(null);
});

test('a busy submit button does not submit again from itself or from a field', async () => {
  await show('form');
  await action().focus();
  await page.keyboard.press('Enter');
  expect((await calls()).submit).toBe(1);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await action().click({ force: true });
  await page.getByLabel('Name').press('Enter');
  expect((await calls()).submit).toBe(1);
  expect(await focused()).toBe('Name');
});

test.each([
  ['pending', 'Save, no longer busy'],
  ['worked', 'Save, done'],
  ['failed', 'Save, failed'],
  ['dialog', 'Save, no longer busy'],
])(
  'a pressed action says it is busy and how it ended (%s)',
  async (name, end) => {
    await show(name);
    await action().focus();
    expect(await announced()).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(announced).toEqual(['Save, busy']);
    // A modal hides everything outside it from assistive technology.
    expect(
      await page.locator('[role="dialog"] [data-action-announcer]').count(),
    ).toBe(name === 'dialog' ? 1 : 0);
    await finish();
    await expect.poll(announced).toEqual([end]);
    expect(await focused()).toBe('the action');
  },
);

test('a message does not outlive the action it was about', async () => {
  await show('pending');
  await action().focus();
  await page.keyboard.press('Enter');
  await expect.poll(announced).toEqual(['Save, busy']);
  await show('worked');
  await expect.poll(announced).toEqual([]);

  await action().focus();
  await page.keyboard.press('Enter');
  await finish();
  await expect.poll(announced).toEqual(['Save, done']);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  expect(await focused()).toBe('the action');
  expect(await announced()).toEqual([]);
});
