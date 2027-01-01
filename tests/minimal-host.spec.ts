import { expect, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { apiJson } from './helpers/live-station-task';
import { startStandInStation } from './helpers/stand-in-engine';

async function read<T>(page: Page, path: string) {
  const answer = await apiJson<{ success: boolean; data: T }>(page, path);
  expect(answer.success, path).toBe(true);
  return answer.data;
}

test('Home and Chat can answer, resume and stop work after withdrawing the starter layouts', async ({
  page,
}, info) => {
  test.setTimeout(600_000);
  const station = await startStandInStation(info, {
    name: 'minimal-host',
    installed: true,
    mode: 'signed-in',
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await station.open(page);
    const { ui } = station.live;
    await page.goto(ui);
    const layouts = () =>
      read<Array<{ id: string }>>(page, '/api/registry/layouts/installed');
    expect((await layouts()).map((item) => item.id)).toContain(
      'builtin:coding',
    );
    const changed = await apiJson<{ success: boolean }>(page, '/config/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ distributionProfile: 'minimal' }),
    });
    expect(changed.success).toBe(true);
    await station.restart();
    await page.goto(ui);
    const home = page.getByRole('main');
    const start = home.getByRole('button', { name: 'Start', exact: true });
    await expect(start).toBeVisible({ timeout: 60_000 });
    expect(await layouts()).toEqual([]);
    await home.getByRole('textbox').first().fill('Ask which gate.');
    await expect(start).toBeEnabled({ timeout: 60_000 });
    async function dispatch(action: () => Promise<void>) {
      const [response] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/orchestration/chat' &&
            response.request().method() === 'POST',
        ),
        action(),
      ]);
      const receipt = await response.json();
      expect(receipt).toMatchObject({
        success: true,
        data: {
          conversationId: expect.any(String),
          sessionId: expect.any(String),
          providerTurnId: expect.any(String),
        },
      });
      return receipt.data;
    }
    const first = await dispatch(() => start.click());
    const history = (sessionId: string) =>
      read<Array<{ method: string; turnId?: string }>>(
        page,
        `/api/orchestration/sessions/${encodeURIComponent(sessionId)}/events`,
      );
    const waiting = async () =>
      (
        await read<{ items: Array<{ acknowledgedAt?: string }> }>(
          page,
          '/api/attention',
        )
      ).items.filter((item) => !item.acknowledgedAt);
    const chat = page.locator('.chat-dock__body').first();
    const question = chat
      .getByRole('form', { name: /^Answer / })
      .filter({ hasText: 'Which gate should I name?' });
    await expect(question).toBeVisible({ timeout: 45_000 });
    await expect.poll(waiting).toHaveLength(1);
    await question.getByRole('radio', { name: /^North gate/ }).check();
    await question.getByRole('button', { name: 'Send', exact: true }).click();
    const answer = chat.getByText('Hello from the stand-in.').first();
    await expect(answer).toBeVisible({ timeout: 45_000 });
    await expect.poll(waiting).toEqual([]);
    const address = page.url();
    await page.goto(`${ui}/settings`);
    await expect(
      page.getByRole('heading', { name: 'Settings', exact: true }),
    ).toBeVisible();
    await station.restart();
    await page.goto(address);
    await expect(answer).toBeVisible({ timeout: 60_000 });
    expect(await layouts()).toEqual([]);
    expect(await history(first.sessionId)).toContainEqual(
      expect.objectContaining({
        method: 'turn.completed',
        turnId: first.providerTurnId,
      }),
    );
    station.hold(true);
    const composer = chat.getByRole('textbox', {
      name: 'Message',
      exact: true,
    });
    await composer.fill('Check the timetable.');
    // A resumed conversation can continue in a different execution Session.
    const followUp = await dispatch(() => composer.press('Enter'));
    expect(followUp.conversationId).toBe(first.conversationId);
    expect(followUp.providerTurnId).not.toBe(first.providerTurnId);
    await expect
      .poll(() => station.log(), { timeout: 45_000 })
      .toContain('said "Check the timetable."');
    await chat.getByRole('button', { name: 'Stop the current turn' }).click();
    await expect
      .poll(() => history(followUp.sessionId), {
        timeout: 30_000,
      })
      .toContainEqual(
        expect.objectContaining({
          method: 'turn.aborted',
          turnId: followUp.providerTurnId,
        }),
      );
    await expect(answer).toBeVisible();
  } finally {
    station.hold(false);
    await station.stop(info);
  }
});
