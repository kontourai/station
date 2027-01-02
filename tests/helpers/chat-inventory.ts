import { expect, type Locator, type Page } from '@playwright/test';
import { MIN_TOUCH_TARGET_PX } from './touch-target';

/** The scope label is one line. Its actual tap target spans both title lines. */
export async function expectPhoneScopeTarget(header: Locator, project: string) {
  const scope = header.getByRole('button', {
    name: `Chat scope, ${project}`,
    exact: true,
  });
  const title = await header
    .locator('.chat-dock__mobile-identity')
    .boundingBox();
  if (!title) throw new Error('Expected a rendered phone chat title');
  const hits = await scope.evaluate(
    (button, { title, floor }) => {
      const cx = title.x + title.width / 2;
      const cy = title.y + title.height / 2;
      const edge = (floor - 1) / 2;
      return [-edge, edge].every((dx) =>
        [-edge, edge].every((dy) =>
          button.contains(document.elementFromPoint(cx + dx, cy + dy)),
        ),
      );
    },
    { title, floor: MIN_TOUCH_TARGET_PX },
  );
  expect(hits, 'Chat scope needs a 44px target across the title').toBe(true);
  return scope;
}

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
