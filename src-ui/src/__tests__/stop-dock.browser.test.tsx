import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { DESKTOP, PHONE, THEMES, tailFixture } from './transcript-tail-fixture';

async function measureStop(page: Page, double: boolean) {
  const stop = page.getByRole('button', { name: 'Stop the current turn' });
  const reply = page.getByText(/The west trail is open/).last();
  const textarea = page.locator('textarea:visible').last();
  await reply.waitFor();
  await stop.waitFor();
  await page.waitForTimeout(2900);
  const a = (await stop.boundingBox())!;
  const nodes = await Promise.all(
    [reply, textarea, stop].map((x) => x.elementHandle()),
  );
  const samples = page.evaluate(async (els) => {
    const button = els[2]!;
    // Observe the second click before React handles it. A miss proves no guard.
    let pendingClicks = 0;
    button.addEventListener(
      'click',
      () => {
        if (button.getAttribute('aria-disabled') === 'true') pendingClicks++;
      },
      true,
    );
    const start = performance.now();
    const rows = [];
    for (;;) {
      const ms = Math.round(performance.now() - start);
      // biome-ignore lint/performance/useDomNodeTextContent: Count only the words visible in this frame.
      const text = document.body.innerText;
      rows.push({
        ms,
        stopping: !!document.querySelector(
          '[data-chat-status-pill="stopping"]',
        ),
        nativeDisabled: button.matches(':disabled'),
        ariaDisabled: button.getAttribute('aria-disabled') === 'true',
        busy: button.getAttribute('aria-busy') === 'true',
        focused: document.activeElement === button,
        draftFocused: document.activeElement === els[1],
        pendingClicks,
        canceled: text.split('Canceled').length - 1,
        rects: els.map((e) => {
          const r = e.getBoundingClientRect();
          return e.isConnected ? [r.x, r.y, r.width, r.height] : null;
        }),
      });
      if (ms >= 2400) return rows;
      await new Promise(requestAnimationFrame);
    }
  }, nodes);
  await page.mouse.click(a.x + a.width / 2, a.y + a.height / 2, {
    clickCount: double ? 2 : 1,
    delay: 30,
  });
  return samples;
}

for (const viewport of [DESKTOP, PHONE]) {
  for (const theme of THEMES) {
    test(`Stop holds the reply, draft and button until Canceled at ${viewport.width} ${theme}`, async () => {
      const phone = viewport === PHONE;
      const { browser, page, errors } = await tailFixture(viewport, {
        theme,
        turns: 1,
        dockHeight: phone ? 326 : 320,
        reducedMotion: 'no-preference',
      });
      try {
        await page.locator('.chat-dock__body').evaluate(
          (e, width) => {
            Object.assign(e.style, {
              position: 'absolute',
              bottom: '0',
              width: `${width}px`,
            });
          },
          phone ? 390 : 644,
        );
        await page.evaluate('window.__hike()');
        const double = phone === (theme === 'dark');
        const rows = await measureStop(page, double);
        const first = rows[0]!;
        const end = rows.findIndex((row) => row.canceled > first.canceled);
        const pending = rows.slice(0, end);
        expect(errors).toEqual([]);
        expect(await page.evaluate('window.__stops')).toBe(1);
        expect(end).toBeGreaterThan(0);
        const started = pending.findIndex((row) => row.stopping);
        expect(started).toBeGreaterThan(0);
        for (const row of pending.slice(started)) {
          expect(row, `${row.ms} ms`).toMatchObject({
            stopping: true,
            nativeDisabled: false,
            ariaDisabled: true,
            busy: true,
            focused: true,
          });
        }
        expect(rows.at(-1)!.pendingClicks).toBe(double ? 1 : 0);
        expect(rows.at(-1)!.draftFocused).toBe(true);
        expect(pending.at(-1)!.ms).toBeGreaterThan(500);
        for (const row of pending)
          expect(row.rects, `${row.ms} ms`).toEqual(first.rects);
        expect(await page.locator('.chat-input__stop-btn').count()).toBe(0);
      } finally {
        await browser.close();
      }
    }, 30000);
  }
}
