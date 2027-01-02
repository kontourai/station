import type { Page } from '@playwright/test';

export function phoneChatDetailsControls(page: Page) {
  return {
    chatActions: page
      .locator('#chat-dock')
      .getByTestId('chat-dock-mobile-header')
      .getByRole('button', { name: 'Chat actions', exact: true }),
    detailsRow: page.getByRole('menuitem', { name: /^Details\b/ }),
  };
}

// Target the status chip specifically. The gear also opens folded Details,
// and a chat title can itself start with “Details”.
export function desktopChatDetailsTrigger(page: Page) {
  return page
    .locator('#chat-dock')
    .getByRole('button', { name: /^Details(?: — .+)?$/ })
    .and(page.locator('[aria-haspopup="dialog"]'));
}

export async function openChatDetailsInputs(page: Page) {
  const reader = page.getByRole('dialog', { name: 'Details', exact: true });
  const work = reader.getByRole('button', { name: 'Work', exact: true });
  if ((await work.getAttribute('aria-expanded')) === 'false')
    await work.click();
  await reader.getByRole('button', { name: /^Messages\b/ }).click();
  return reader;
}

/**
 * Desktop Agents: the Details card's Activity row while the card
 * is beside the transcript, else the More dock actions row.
 */
export async function openDesktopBackgroundTasks(page: Page) {
  const activity = page
    .locator('#chat-dock')
    .getByRole('button', { name: /^Activity.*Open agents/i });
  if (await activity.isVisible()) {
    await activity.click();
    return;
  }
  await page.getByRole('button', { name: /^More dock actions/ }).click();
  await page.getByRole('menuitem', { name: /^Agents/ }).click();
}
