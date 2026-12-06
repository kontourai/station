// @vitest-environment node
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build, stop } from 'esbuild';
import { expect, test } from 'vitest';

declare global {
  interface Window {
    stationDateFormats: Pick<
      typeof import('../utils/relativeTime'),
      'absoluteTime' | 'clockTime' | 'relativeTime'
    >;
  }
}

test('date labels follow browser locale and timezone changes between tasks', async () => {
  try {
    const bundle = await build({
      entryPoints: [
        fileURLToPath(new URL('../utils/relativeTime.ts', import.meta.url)),
      ],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      globalName: 'stationDateFormats',
    });
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const session = await context.newCDPSession(page);
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        for (const locale of ['en_US', 'de_DE']) {
          await session.send('Emulation.setLocaleOverride', { locale });
          for (const timeZone of ['America/Denver', 'Asia/Tokyo']) {
            await session.send('Emulation.setTimezoneOverride', {
              timezoneId: timeZone,
            });
            const labels = await page.evaluate(() => {
              const instant = new Date('2026-10-01T17:32:00Z');
              const now = Date.parse('2026-10-20T17:32:00Z');
              return {
                defaults: Intl.DateTimeFormat().resolvedOptions(),
                actual: [
                  window.stationDateFormats.absoluteTime(instant.getTime()),
                  window.stationDateFormats.clockTime(
                    instant.getTime(),
                    instant.getTime(),
                  ),
                  window.stationDateFormats.relativeTime(
                    instant.getTime(),
                    now,
                  ),
                ],
                expected: [
                  instant.toLocaleString(undefined, {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                  instant.toLocaleTimeString(undefined, {
                    hour: 'numeric',
                    minute: '2-digit',
                  }),
                  instant.toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                  }),
                ],
              };
            });
            expect(labels.defaults.locale).toBe(locale.replace('_', '-'));
            expect(labels.defaults.timeZone).toBe(timeZone);
            expect(labels.actual, `${locale}/${timeZone}`).toEqual(
              labels.expected,
            );
          }
        }
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    stop();
  }
});
