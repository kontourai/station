import { expect, type Locator, type Page } from '@playwright/test';

type Scope = Page | Locator;
function owningPage(scope: Scope): Page {
  return 'page' in scope ? scope.page() : scope;
}

function findRunSetup(scope: Scope): Locator {
  const page = owningPage(scope);
  return page
    .getByRole('dialog', {
      name: /^(Agent & model(?: options)?|Chat settings)$/,
    })
    .filter({
      has: page.getByRole('button', { name: 'Close settings', exact: true }),
    });
}

/** Open the real, portaled setup using its trigger; never interact with inert choices. */
async function openRunSetup(scope: Scope): Promise<Locator> {
  const panel = findRunSetup(scope);
  if (!(await panel.isVisible())) {
    // Both composer owners place setup in the bottom toolbar next to Send/Start.
    await scope
      .locator('.chat-controls-row, .start-composer__bar')
      .getByTestId('run-setup-trigger')
      .filter({ visible: true })
      .last()
      .click();
  }
  await expect(panel).toBeVisible();
  return panel;
}

export async function runSetupControl(
  scope: Scope,
  select: (panel: Locator) => Locator,
): Promise<Locator> {
  return select(await openRunSetup(scope));
}

/** Call after the child picker settles, before returning to the draft. */
export async function closeRunSetup(scope: Scope): Promise<void> {
  const panel = findRunSetup(scope);
  if (await panel.isVisible())
    await panel
      .getByRole('button', { name: 'Close settings', exact: true })
      .click();
}
