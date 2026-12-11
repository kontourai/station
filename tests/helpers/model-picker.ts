import type { Locator, Page } from '@playwright/test';
import { runSetupControl } from './run-setup';

export function modelPicker(page: Page): Locator {
  return page
    .getByRole('dialog', { name: 'Agent & model', exact: true })
    .filter({
      has: page.getByRole('button', {
        name: 'Close model picker',
        exact: true,
      }),
    });
}

export async function composerModelTrigger(
  composer: Locator,
): Promise<Locator> {
  const previewChip = composer.locator(
    '.composer-choices > .chat-input__model-btn',
  );
  if (await previewChip.count()) return previewChip;
  return runSetupControl(composer, (panel) =>
    panel.locator('.chat-input__model-btn'),
  );
}
