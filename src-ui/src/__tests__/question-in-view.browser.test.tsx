import { expect, test } from 'vitest';
import { captureSettledScreenshot } from './scroll-browser-fixture';
import {
  DESKTOP,
  frames,
  PHONE,
  tailFixture,
  transcript,
} from './transcript-tail-fixture';

for (const viewport of [DESKTOP, PHONE]) {
  const phone = viewport === PHONE;
  test(`opening and uncovering a short dock shows the question first at ${viewport.width}px`, async () => {
    const { page, browser, errors } = await tailFixture(viewport, {
      question: true,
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
