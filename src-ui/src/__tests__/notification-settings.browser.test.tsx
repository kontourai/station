/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { defaultNotificationPreferences } from '@kontourai/station-contracts/notification-preferences';
import { Select } from '@kontourai/ui/react';
import { chromium, type Page } from '@playwright/test';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { NavigationProvider } from '../contexts/NavigationContext';
import NotificationDeliverySettings from '../views/settings/NotificationDeliverySettings';
import { NotificationSoundSettings } from '../views/settings/NotificationSoundSettings';

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useNotificationPreferencesQuery: () => ({
    data: {
      ...defaultNotificationPreferences(),
      agentNotifications: 'attention-only',
      quietHours: { start: '22:00', end: '07:00', allowAttention: true },
    },
  }),
  usePairedDevicesQuery: () => ({
    data: [
      {
        id: 'phone',
        name: `Personal${'Workphone'.repeat(9)}`,
        revokedAt: null,
      },
    ],
  }),
  usePatchNotificationPreferencesMutation: () => ({ isPending: false }),
  useUpdateNotificationPreferencesMutation: () => ({ isPending: false }),
}));

async function checkSettingsFields(page: Page, width: number) {
  const fields = await page
    .locator('main select, main input, main textarea')
    .evaluateAll((controls) =>
      controls.map((control) => {
        const rect = control.getBoundingClientRect();
        const style = getComputedStyle(control);
        return {
          label:
            control.getAttribute('aria-label') ??
            control.parentElement?.textContent,
          height: rect.height,
          width: rect.width,
          checkbox: control.matches('[type=checkbox]'),
          range: control.matches('[type=range]'),
          font: parseFloat(style.fontSize),
        };
      }),
    );
  expect(fields.filter((field) => field.checkbox)).toHaveLength(3);
  expect(fields.filter((field) => !field.checkbox)).toHaveLength(11);
  if (width >= 600) return;
  for (const field of fields) {
    expect
      .soft(Math.min(field.height, field.width), field.label ?? '')
      .toBeGreaterThanOrEqual(44);
    if (!field.checkbox && !field.range)
      expect.soft(field.font, field.label ?? '').toBeGreaterThanOrEqual(16);
  }
}

test('notification choices fit and Settings editors stay readable with full phone targets', async () => {
  const { container } = render(
    <main className="settings" style={{ padding: 24 }}>
      <div className="settings__project-scope">
        <Select aria-label="Defaults for" className="editor-select">
          <option>All projects</option>
        </Select>
      </div>
      <section className="settings__section">
        <div className="page-row__control">
          <Select
            aria-label="Chats without a project"
            className="editor-select"
          >
            <option>Private folder</option>
          </Select>
        </div>
        <div className="settings__field">
          <input
            className="editor-input"
            type="text"
            aria-label="Default model"
          />
          <textarea aria-label="Instructions" />
          <input type="range" aria-label="Chat font size" />
          <select className="editor-select" aria-label="Approval mode">
            <option>Ask</option>
          </select>
        </div>
        <NotificationDeliverySettings />
        <NotificationSoundSettings />
      </section>
    </main>,
    { wrapper: NavigationProvider },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Device alerts (1)' }));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const path of [
      'src-ui/public/fonts/dm-sans-latin.woff2',
      'node_modules/@kontourai/ui/tokens/fonts/hanken-grotesk-latin.woff2',
    ]) {
      await page.route(`**/fonts/${path.split('/').pop()}`, (route) =>
        route.fulfill({
          path: resolve(import.meta.dirname, '../../..', path),
          headers: { 'Access-Control-Allow-Origin': '*' },
        }),
      );
    }
    await page.setContent(
      `<!doctype html><base href="http://station.test/"><body>${container.innerHTML}</body>`,
    );
    for (const file of [
      'index.css',
      'components/editor-controls.css',
      'components/Checkbox.css',
      'components/DisclosureToggle.css',
      'components/Toggle.css',
      'views/SettingsView.css',
    ]) {
      await page.addStyleTag({
        content: resolveCssImports(resolve(import.meta.dirname, '..', file)),
      });
    }
    for (const font of ['DM Sans', 'Hanken Grotesk']) {
      expect(
        await page.evaluate(
          async (family) =>
            (await document.fonts.load(`400 16px "${family}"`)).length,
          font,
        ),
      ).toBeGreaterThan(0);
    }
    expect(
      await page.getByRole('combobox', { name: 'Show alerts' }).isVisible(),
    ).toBe(true);
    const sound = page.getByRole('switch', { name: 'Needs you sound' });
    expect(await sound.locator('.station-toggle__thumb').isVisible()).toBe(
      true,
    );
    const agent = page.getByRole('combobox', { name: 'Agent notifications' });
    await agent.selectOption('attention-only');
    await agent.focus();
    await page.keyboard.press('Tab');
    const quiet = page.getByRole('checkbox', {
      name: 'Quiet hours',
      exact: true,
    });
    expect(
      await quiet.evaluate((input) => input.matches(':focus-visible')),
    ).toBe(true);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 1100 });
      for (const [theme, density, scale] of [
        ['light', 'comfortable', '1'],
        ['dark', 'comfortable', '1'],
        ['light', 'compact', '0.9'],
        ['dark', 'compact', '1.25'],
      ] as const) {
        await page.evaluate(
          ({ theme, density, scale }) => {
            Object.assign(document.documentElement.dataset, { theme, density });
            document.documentElement.style.setProperty(
              '--st-font-scale',
              scale,
            );
          },
          { theme, density, scale },
        );
        const capture = process.env.STATION_NOTIFICATION_CAPTURE_DIR;
        if (capture && scale === '1')
          await page.screenshot({
            fullPage: true,
            path: resolve(capture, `${width}-${theme}.png`),
          });
        await checkSettingsFields(page, width);
        for (const field of ['Defaults for', 'Chats without a project']) {
          const gap = await page.getByLabel(field).evaluate((select) => {
            const style = getComputedStyle(select);
            const canvas = document.createElement('canvas').getContext('2d')!;
            canvas.font = style.font;
            const text = (select as HTMLSelectElement).selectedOptions[0]!.text;
            const caret =
              select.parentElement!.querySelector('.select__chevron')!;
            return (
              caret.getBoundingClientRect().left -
              select.getBoundingClientRect().left -
              select.clientLeft -
              parseFloat(style.paddingLeft) -
              canvas.measureText(text).width
            );
          });
          expect
            .soft(gap, `${field} at ${width}px, ${theme} ${scale}`)
            .toBeGreaterThanOrEqual(4);
        }
        const devices = page.getByRole('button', { name: 'Device alerts (1)' });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(width);
        if (width < 600) {
          expect((await sound.boundingBox())?.height).toBeGreaterThanOrEqual(
            44,
          );
          expect((await devices.boundingBox())?.height).toBeGreaterThanOrEqual(
            44,
          );
        }
        expect(
          await page
            .getByRole('checkbox', {
              name: /Hide content on the lock screen for PersonalWorkphone/,
            })
            .count(),
        ).toBe(1);
        expect
          .soft(
            await agent.evaluate((select) => {
              const style = getComputedStyle(select);
              const canvas = document.createElement('canvas').getContext('2d')!;
              canvas.font = style.font;
              const text = (select as HTMLSelectElement).selectedOptions[0]!
                .text;
              return (
                select.clientWidth -
                parseFloat(style.paddingLeft) -
                parseFloat(style.paddingRight) -
                canvas.measureText(text).width
              );
            }),
            `space beside the selected agent level at ${width}px, ${theme} ${scale}`,
          )
          .toBeGreaterThanOrEqual(0);
      }
    }
  } finally {
    await browser.close();
  }
}, 60000);
