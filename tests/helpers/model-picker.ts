import type { Locator, Page } from '@playwright/test';

export function modelPicker(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Agent & model', exact: true });
}

export function composerModelTrigger(composer: Locator, name: string): Locator {
  return composer.getByRole('button', { name, exact: true });
}
