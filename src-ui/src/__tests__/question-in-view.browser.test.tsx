import {
  inputRequestFormRecord,
  inputRequestFromRequestEvent,
} from '@kontourai/station-shared/input-request';
import { expect, test } from 'vitest';
import { readKiroUserInput } from '../../../src-server/providers/adapters/acp-input-requests';
import { emulateKeyboard } from '../../../tests/helpers/keyboard-emulation';
import { customAppearanceVisualCss } from '../lib/custom-appearance/visual-css';
import { captureSettledScreenshot } from './scroll-browser-fixture';
import {
  DESKTOP,
  distanceFromEnd,
  frames,
  PHONE,
  tailFixture,
  transcript,
} from './transcript-tail-fixture';

function meetingRequest() {
  const question = 'Where should we meet?';
  const input = readKiroUserInput(
    { question, options: [{ title: 'South gate' }, { title: 'Old bridge' }] },
    { engineName: 'OpenCode' },
  );
  if (input.kind !== 'form') throw Error('Expected a form');
  const event = {
    eventId: 'ask-meeting',
    threadId: 'tail-session',
    provider: 'opencode',
    method: 'request.opened',
    requestType: 'approval',
    requestId: 'meeting',
    createdAt: '2026-11-01T00:00:00.000Z',
    title: question,
    payload: { toolName: '_kiro/userInput', inputRequest: input.form },
  };
  const form = inputRequestFromRequestEvent(event)!;
  const record = {
    eventId: event.eventId,
    threadId: event.threadId,
    requestId: event.requestId,
    kind: 'form',
    ...inputRequestFormRecord(form, event.payload),
  };
  return { question, event, record };
}

test('a disconnected reader keeps the question when the card cannot open', async () => {
  const { page, browser, errors } = await tailFixture(PHONE, {
    question: 'later',
    touch: true,
    turns: 1,
    toolCalls: 0,
  });
  try {
    const { event, record, question } = meetingRequest();
    const log = transcript(page);
    await page.evaluate(
      `window.__showQuestion(${JSON.stringify(event)},${JSON.stringify({ ...record, outcome: 'pending' })})`,
    );
    await log
      .getByText('Connect to this Station to answer this request.')
      .waitFor({ timeout: 4000 });
    expect(
      await log.getByRole('button', { name: 'Answer', exact: true }).count(),
    ).toBe(0);
    expect(
      await log.locator('.input-request-record').allTextContents(),
    ).toEqual([`${question} · Waiting for you`]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);

for (const viewport of [DESKTOP, PHONE]) {
  const phone = viewport === PHONE;
  test(`a question appears once on its card, then in history at ${viewport.width}px`, async () => {
    const { question, event, record } = meetingRequest();
    const { page, browser, errors } = await tailFixture(viewport, {
      question: 'later',
      readerPositions: true,
      touch: phone,
      turns: 1,
      toolCalls: 0,
    });
    try {
      page.setDefaultTimeout(4000);
      const log = transcript(page);
      const show = async (open: boolean, outcome: 'pending' | 'accepted') => {
        await page.evaluate(
          `window.__showQuestion(${JSON.stringify(open ? event : null)},${JSON.stringify({ ...record, outcome })})`,
        );
        await frames(page);
      };
      await page.addStyleTag({
        content: customAppearanceVisualCss({
          version: 1,
          name: 'Valley',
          palette: {},
          css: '',
          visual: { landscape: 0.65 },
        }).kept,
      });
      await show(false, 'pending');
      const history = log.locator('.input-request-record');
      await history.waitFor();
      expect
        .soft(await history.textContent())
        .toBe(`${question} · Waiting for you`);
      await show(true, 'pending');
      const card = log.locator(
        phone
          ? '.request-card__question'
          : '.input-request-card__group > legend',
      );
      await card.waitFor();
      expect.soft(await card.textContent()).toBe(question);
      expect.soft(await history.count()).toBe(0);
      if (phone)
        await log.getByRole('button', { name: 'Answer', exact: true }).click();
      const answer = page.getByRole('form', { name: 'Answer OpenCode' });
      await answer.waitFor();
      expect
        .soft(
          await answer
            .locator('.input-request-card__group > legend')
            .textContent(),
        )
        .toBe(question);
      expect
        .soft(await answer.locator('.input-request-card__message').count())
        .toBe(0);
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await frames(page);
        const colors = await answer.evaluate((el) => {
          const scope = el.closest('[role=dialog]');
          const actual = getComputedStyle(el).backgroundColor;
          const panel = document.createElement('div');
          panel.style.backgroundColor = 'var(--k-panel)';
          el.append(panel);
          const expected = getComputedStyle(scope ?? panel).backgroundColor;
          panel.remove();
          return { actual, expected };
        });
        expect.soft(colors.actual).toBe(colors.expected);
        expect.soft(colors.actual).toMatch(/^rgb\(/);
        await captureSettledScreenshot(
          page,
          `.kontourai/question-in-view/asked-${viewport.width}-${theme}.png`,
        );
      }
      if (phone)
        await page
          .getByRole('button', { name: 'Close and answer later' })
          .click();
      await show(false, 'accepted');
      await history.waitFor();
      expect
        .soft(await history.textContent())
        .toBe(`${question} · You answered`);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 20000);
  test(`opening and uncovering a short dock shows the question first at ${viewport.width}px`, async () => {
    const { page, browser, errors } = await tailFixture(viewport, {
      question: 'waiting',
      readerPositions: true,
      dockHeight: phone ? 280 : 282,
      touch: phone,
      theme: 'light',
    });
    try {
      page.setDefaultTimeout(4000);
      const log = transcript(page);
      const prompt = log
        .getByText('Where should we meet?', { exact: true })
        .first();
      const stop = page.getByRole('button', { name: 'Stop the current turn' });
      await prompt.waitFor();
      await stop.waitFor();
      await frames(page);
      const checkStart = async () => {
        const bounds = (await log.boundingBox())!;
        const question = (await prompt.boundingBox())!;
        expect(question.y).toBeGreaterThanOrEqual(bounds.y - 1);
        expect(question.y + question.height).toBeLessThanOrEqual(
          bounds.y + bounds.height + 1,
        );
        expect(
          await page.locator('[data-chat-status-pill="answer"]').isVisible(),
        ).toBe(false);
        await stop.click({ trial: true });
      };
      await captureSettledScreenshot(
        page,
        `.kontourai/question-in-view/open-${viewport.width}.png`,
      );
      await checkStart();
      const box = (await log.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -500);
      await frames(page);
      await page.locator('[data-chat-status-pill="answer"]').waitFor();
      await page.evaluate('window.__cover(true)');
      await log.waitFor({ state: 'hidden' });
      await frames(page, 3);
      await page.evaluate('window.__cover(false)');
      await log.waitFor();
      await frames(page);
      await checkStart();
      if (phone)
        await log.getByRole('button', { name: 'Answer', exact: true }).click();
      const form = page.getByRole('form', { name: 'Answer OpenCode' });
      await form.getByRole('radio', { name: 'South gate' }).click();
      expect(
        await form.getByRole('radio', { name: 'South gate' }).isChecked(),
      ).toBe(true);
      await frames(page);
      const send = (phone ? page.getByRole('dialog') : form).getByRole(
        'button',
        { name: 'Send', exact: true },
      );
      await send.scrollIntoViewIfNeeded();
      await frames(page);
      await send.click({ trial: true });
      await captureSettledScreenshot(
        page,
        `.kontourai/question-in-view/choices-${viewport.width}.png`,
      );
      await form.getByRole('radio', { name: /Other/ }).click();
      const answer = form.getByRole('textbox');
      await answer.click();
      await frames(page);
      const before = (await answer.boundingBox())!.y;
      await answer.pressSequentially('Visitor centre');
      await frames(page);
      expect((await answer.boundingBox())!.y).toBeCloseTo(before, 0);
      await page.evaluate('window.__setLayoutHeight(260)');
      await frames(page);
      expect(await answer.inputValue()).toBe('Visitor centre');
      expect((await answer.boundingBox())!.y).toBeCloseTo(before, 0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 20000);
}

test('a question arriving while reading earlier messages leaves the visible row in place', async () => {
  const { browser, page, errors } = await tailFixture(DESKTOP, {
    question: 'later',
    readerPositions: true,
    dockHeight: 282,
  });
  try {
    const log = transcript(page);
    await frames(page);
    await log.hover();
    await page.mouse.wheel(0, -560);
    await frames(page);
    const firstVisible = () =>
      log.evaluate((element) => {
        const top = element.getBoundingClientRect().top;
        const row = [
          ...element.querySelectorAll('[data-chat-message-key]'),
        ].find((node) => node.getBoundingClientRect().bottom > top);
        return (
          row && {
            key: row.getAttribute('data-chat-message-key'),
            y: row.getBoundingClientRect().top - top,
          }
        );
      });
    const before = await firstVisible();
    expect(before).toBeDefined();
    await page.evaluate('window.__openQuestion()');
    await log.getByRole('form').waitFor();
    await frames(page);
    expect(await firstVisible()).toEqual(before);
    await page.getByRole('button', { name: /^Question/ }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test('the composer keeps focus and its draft when a question arrives', async () => {
  const { browser, page, errors } = await tailFixture(DESKTOP, {
    question: 'later',
    readerPositions: true,
    dockHeight: 282,
  });
  try {
    const draft = page.locator('.chat-input textarea').first();
    await draft.fill('Bring a map');
    await page.evaluate('window.__openQuestion()');
    await transcript(page).getByRole('form').waitFor();
    await frames(page);
    await page.keyboard.type(' and water');
    expect(await draft.inputValue()).toBe('Bring a map and water');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test('two questions keep a counted shortcut and answering the first reveals the next', async () => {
  const { browser, page, errors } = await tailFixture(DESKTOP, {
    question: 'pair',
    readerPositions: true,
    dockHeight: 282,
  });
  try {
    const log = transcript(page);
    const first = log
      .getByRole('form')
      .filter({ hasText: 'Where should we meet?' });
    await first.waitFor();
    await frames(page);
    await page
      .getByRole('button', { name: /^Question \(2\)/ })
      .click({ trial: true });
    const commands: unknown[] = [];
    await page.route('**/api/orchestration/commands', async (route) => {
      commands.push(route.request().postDataJSON());
      await route.fulfill({
        json: {
          success: true,
          receipt: {
            threadId: 'tail-session',
            status: 'accepted',
            commandType: 'respondToRequest',
          },
        },
      });
    });
    await first.getByRole('radio', { name: 'South gate' }).click();
    await first.getByRole('button', { name: 'Send', exact: true }).click();
    await log.getByText('Sent to OpenCode').waitFor();
    expect(commands).toEqual([
      expect.objectContaining({
        requestId: 'meeting',
        expectedRequestEventId: 'ask-meeting',
        decision: 'accept',
      }),
    ]);
    // The next event window drops the request the engine has now resolved.
    await page.evaluate('window.__resolveMeeting()');
    await frames(page);
    const next = log
      .getByText('Which day works best?', { exact: true })
      .first();
    const bounds = (await log.boundingBox())!;
    const question = (await next.boundingBox())!;
    expect(question.y).toBeGreaterThanOrEqual(bounds.y - 1);
    expect(question.y + question.height).toBeLessThanOrEqual(
      bounds.y + bounds.height + 1,
    );
    expect(
      await page.locator('[data-chat-status-pill="answer"]').isVisible(),
    ).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

for (const viewport of [DESKTOP, PHONE]) {
  test(`a focused answer stays in place past the input grace period and through streamed text at ${viewport.width}px`, async () => {
    const phone = viewport === PHONE;
    const { page, browser, errors } = await tailFixture(viewport, {
      question: 'waiting',
      readerPositions: true,
      dockHeight: 282,
      touch: phone,
    });
    try {
      const log = transcript(page);
      if (phone)
        await log.getByRole('button', { name: 'Answer', exact: true }).tap();
      const form = page.getByRole('form', { name: 'Answer OpenCode' });
      const other = form.getByRole('radio', { name: /Other/ });
      await other.waitFor();
      if (!phone) {
        await log.hover();
        await page.mouse.wheel(0, 500);
        await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
      }
      await other.click();
      const answer = form.getByRole('textbox');
      await answer.click();
      if (phone) await emulateKeyboard(page, 370);
      await frames(page);
      const before = (await answer.boundingBox())!;
      if (phone)
        expect(before.y + before.height).toBeLessThanOrEqual(
          PHONE.height - 370,
        );
      await page.keyboard.type('Visitor centre');
      // Wait past the deferred scroll that follows a press, even on fast hosts.
      await page.waitForTimeout(1250);
      expect(
        (await answer.boundingBox())!.y,
        'after the press settles',
      ).toBeCloseTo(before.y, 0);
      const height = () => log.evaluate((el) => el.scrollHeight);
      const initial = await height();
      await page.evaluate(
        'window.__streamTail(" The path continues through the park.".repeat(24))',
      );
      await expect.poll(height).toBeGreaterThan(initial + 50);
      await frames(page);
      await page.keyboard.type(' at noon');
      expect(await answer.inputValue()).toBe('Visitor centre at noon');
      expect(
        (await answer.boundingBox())!.y,
        'while the reply grows',
      ).toBeCloseTo(before.y, 0);
      if (!phone) {
        const bounds = (await log.boundingBox())!;
        await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2);
        await page.mouse.wheel(0, -38);
        await expect
          .poll(async () => (await answer.boundingBox())!.y)
          .toBeGreaterThan(before.y + 20);
        await frames(page);
        const moved = (await answer.boundingBox())!.y;
        await page.evaluate('window.__setLayoutHeight(260)');
        await frames(page);
        expect((await answer.boundingBox())!.y).toBeCloseTo(moved, 0);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 20000);
}

test('with no answer in progress the transcript follows new text after a press', async () => {
  const { page, browser, errors } = await tailFixture(DESKTOP, {
    readerPositions: true,
    dockHeight: 282,
  });
  try {
    const log = transcript(page);
    const reply = log.getByText(/^Reply 6:/);
    await reply.waitFor();
    await frames(page);
    await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
    await reply.hover();
    await page.mouse.down();
    // Finish rendering the last paragraph while the pointer is held. Unlike
    // a new message, this reaches the same deferred scroll as a growing form.
    await reply.evaluate((el) => {
      const text = document.createElement('span');
      text.textContent = ' The path continues through the park.'.repeat(30);
      el.append(text);
    });
    await frames(page);
    expect(await distanceFromEnd(page)).toBeGreaterThan(50);
    await page.mouse.up();
    await expect
      .poll(() => distanceFromEnd(page), { timeout: 5000 })
      .toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);
