import type { Locator } from '@playwright/test';
import { runSetupControl } from './run-setup';

/**
 * The model picker is one dialog named by its visible title (#4403): "Model",
 * or "Engine & model" where an execution Agent or Station can be chosen too.
 */
export const MODEL_PICKER_NAME = /^(Model|Engine & model)$/;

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
