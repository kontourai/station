/**
 * A message that appears moves nothing (docs/patterns/frontend.md). The screens
 * and the Station are real; only the write that fails is answered here.
 *
 * `stillMoves` marks a screen that still pushes its page, and accepts only that
 * reason. Fixing the screen turns its case red: call `expectNothingMoves` then.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { mockChatShell } from './helpers/chat-shell-fixture';
import { test } from './helpers/fixture-audit';
import { expectNothingMoves } from './helpers/no-movement';
import { installMockOrchestrationSse } from './helpers/orchestration';
import {
  ANSWER,
  storeConversation,
} from './helpers/stored-conversation-fixture';

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Every write from here on fails; reads keep their real answers. A 500 can
 * follow a write that landed, a 422 is a refusal.
 */
async function refuseWrites(page: Page, status = 500) {
  await page.route('**/*', (route) =>
    WRITES.has(route.request().method())
      ? route.fulfill({
          status,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            error: 'Refused by the test',
          }),
        })
      : route.fallback(),
  );
}

/**
 * Late reads move a page too; they are not what these cases are about. One that
 * was refused is tried again seconds later, so the page has to stay still for
 * longer than that, with no placeholder left on it.
 */
async function settled(page: Page) {
  await page.waitForLoadState('load');
  let last = -1;
  let still = 0;
  await expect
    .poll(
      async () => {
        const [height, loading] = await page.evaluate(() => [
          [...document.querySelectorAll('body *')].reduce(
            (sum, element) => sum + element.getBoundingClientRect().top,
            0,
          ),
          document.querySelectorAll('.skeleton-block, .skeleton-list').length,
        ]);
        still = !loading && Math.abs(height - last) < 1 ? still + 1 : 0;
        last = height;
        return still >= 5;
      },
      { intervals: [700], timeout: 30_000 },
    )
    .toBe(true);
}

async function stillMoves(...args: Parameters<typeof expectNothingMoves>) {
  await expect(expectNothingMoves(...args)).rejects.toThrow(
    /things outside the control moved/,
  );
}

type Case = (page: Page) => Promise<{
  control: Locator;
  action: () => Promise<unknown>;
  message: Locator;
  status?: number;
}>;

/** The title and controls of its own row that a message lies on. */
const coveredBy = (message: Locator) =>
  message.evaluate((element) => {
    const strip = element
      .closest('.attached-notice__strip')
      ?.getBoundingClientRect();
    const own = element
      .closest('.page-row')
      ?.querySelectorAll(
        '.page-row__label, .page-row__control :is(button, select, input)',
      );
    if (!strip || !own) return [];
    // The title's line is two pixels taller than its letters.
    return [...own]
      .filter((part) => {
        const box = part.getBoundingClientRect();
        return (
          Math.min(box.bottom, strip.bottom) - Math.max(box.top, strip.top) >
            2 &&
          Math.min(box.right, strip.right) - Math.max(box.left, strip.left) > 2
        );
      })
      .map((part) => part.className || part.tagName);
  });

const row = (inside: Locator) =>
  inside.locator(
    'xpath=ancestor::*[contains(concat(" ", @class, " "), " page-row ")][1]',
  );

const SETTINGS: Record<string, Case> = {
  'a choice under Your account': async (page) => {
    await page.goto('/settings');
    const mode = page.getByRole('combobox', { name: 'Default send mode' });
    await expect(mode).toBeVisible();
    // Loads after the rows above it.
    await expect(page.getByRole('radio').first()).toBeAttached();
    return {
      control: row(mode),
      action: () => mode.selectOption({ index: 1 }),
      // The answer got lost: Station is finding out by itself.
      message: page.getByText('Still saving…'),
    };
  },
  'a new-chat default that was never set': async (page) => {
    await page.goto('/settings');
    const mode = page.getByRole('combobox', { name: /^New Codex chats/ });
    await expect(mode).toBeVisible();
    // Loads after the rows above it.
    await expect(page.getByRole('radio').first()).toBeAttached();
    return {
      control: row(mode),
      action: () => mode.selectOption('ask'),
      message: page.getByText('This choice isn’t saved.'),
      status: 422,
    };
  },
  'an answer in About you': async (page) => {
    await page.goto('/settings');
    const answer = page.getByRole('radio', { name: 'Researcher' });
    await answer.scrollIntoViewIfNeeded();
    return {
      control: row(answer),
      action: () => answer.click(),
      message: page.getByText(/^That answer wasn’t saved/),
    };
  },
  'the Station name': async (page) => {
    await page.goto('/settings?view=advanced');
    const name = page.getByLabel('Station name');
    await name.fill('Front desk');
    return {
      control: page.locator('.station-name-control'),
      action: () => page.getByRole('button', { name: 'Save name' }).click(),
      message: page.getByText(/^Name not saved/),
    };
  },
  'a knowledge store': async (page) => {
    await page.goto('/settings?view=knowledge');
    const create = page.getByRole('button', {
      name: 'Create recommended store',
    });
    await expect(create).toBeVisible();
    return {
      control: create.locator(
        'xpath=ancestor::*[contains(@class, "empty")][1]',
      ),
      action: () => create.click(),
      message: page.getByText('Your knowledge store wasn’t created.'),
    };
  },
  // The test browser has no microphone, so the test is refused by itself.
  'the microphone test': async (page) => {
    await page.goto('/settings?view=voice');
    const start = page.getByRole('button', { name: 'Test microphone' });
    await expect(start).toBeVisible();
    return {
      control: row(start),
      action: () => start.click(),
      // A computer without a microphone says so; both stand at the same place.
      message: page.getByText(
        /^(The microphone could not start|No microphone was found)/,
      ),
    };
  },
  'the save bar': async (page) => {
    await page.goto('/settings?view=permissions');
    const mode = page.getByRole('combobox', { name: 'Default approval mode' });
    await mode.selectOption({ index: 1 });
    const bar = page.getByRole('group', { name: 'Save settings' });
    return {
      control: bar,
      action: () =>
        bar.getByRole('button', { name: 'Save', exact: true }).click(),
      message: bar.getByText(/could not be saved/),
    };
  },
};

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    for (const [name, open] of Object.entries(SETTINGS))
      test(`Settings: ${name}`, async ({ page }) => {
        const { control, action, message, status } = await open(page);
        await settled(page);
        await refuseWrites(page, status);
        await expectNothingMoves(page, { control, action, message });
        expect(await coveredBy(message)).toEqual([]);
      });

    test('a form that could not be sent', async ({ page }) => {
      // New agent adds its error between two fields.
      await page.goto('/agents');
      await page.getByRole('button', { name: 'New agent' }).first().click();
      const form = page.getByRole('dialog', { name: 'New agent' });
      await form.getByLabel('Name').fill('Release notes writer');
      await form.getByLabel('What should it do?').fill('Write release notes.');
      await settled(page);
      await refuseWrites(page);
      const create = form.getByRole('button', { name: 'Create', exact: true });
      await stillMoves(page, {
        control: create.locator('xpath=..'),
        action: () => create.click(),
        message: form.getByRole('alert'),
      });
    });

    test('a chat message that is too long to send', async ({ page }) => {
      // A stored chat, so that the case needs no engine.
      await mockChatShell(page);
      await installMockOrchestrationSse(page);
      await storeConversation(page);
      await page.goto('/?dock=open&maximize=true');
      const dock = page.locator('#chat-dock');
      await dock
        .getByRole('button', { name: /^Stored pricing review\b/ })
        .click();
      await expect(dock.getByText(ANSWER, { exact: true })).toBeVisible();
      const composer = dock.locator('.chat-input');
      const box = composer.locator('textarea');
      await expect(box).toBeVisible();
      await settled(page);
      await expectNothingMoves(page, {
        control: composer,
        action: () => box.fill('word '.repeat(60_000)),
        message: page.getByText(/characters over the limit/),
      });
    });
  });
