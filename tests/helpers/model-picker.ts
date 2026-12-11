import type { Locator, Page } from '@playwright/test';
import { runSetupControl } from './run-setup';

export function modelPicker(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Agent & model', exact: true });
}

export async function composerModelTrigger(
  composer: Locator,
  name: string,
): Promise<Locator> {
  const select = (scope: Locator) =>
    scope.getByRole('button', { name, exact: true });
  const direct = select(composer);
  if (await direct.count()) return direct;
  return runSetupControl(composer, select);
}
