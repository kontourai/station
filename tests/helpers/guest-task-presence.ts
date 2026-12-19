import { expect, type Page } from '@playwright/test';

// These are two signed-in people on the same publication. The Viewer has
// a read-only browser, the Commenter can participate. Never set either
// person's presence through the operator API.
export async function checkGuestPresence(
  api: string,
  operatorHeaders: Record<string, string>,
  guest: Page,
  viewer: Page,
  capture: (name: string, page: Page) => Promise<void>,
) {
  const toggle = async (enabled: boolean) => {
    const response = await fetch(
      `${api}/api/feature-previews/shared-task-presence`,
      {
        method: 'PUT',
        headers: operatorHeaders,
        body: JSON.stringify({ enabled }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
  };
  const opener = guest.getByRole('button', {
    name: 'Show me here',
    exact: true,
  });
  const observed = viewer.getByRole('button', {
    name: 'Here now · 1',
    exact: true,
  });
  const sheet = (page: Page) => page.getByRole('dialog', { name: 'Here now' });
  const reply = guest.getByRole('textbox', { name: 'Reply to this Task' });
  await expect(opener).toHaveCount(0);
  await toggle(true);
  await Promise.all([guest.reload(), viewer.reload()]);
  await expect(opener).toBeVisible({ timeout: 15000 });
  await expect(viewer.getByRole('tab', { name: 'Brief' })).toBeVisible();
  await expect(observed).toHaveCount(0);
  await expect(
    viewer.getByRole('button', { name: 'Show me here' }),
  ).toHaveCount(0);
  await reply.fill('Private draft while checking who is here');
  await opener.press('Enter');
  const own = sheet(guest);
  const shareTyping = own.getByRole('checkbox', {
    name: 'Show when I’m typing',
  });
  await expect(shareTyping).not.toBeChecked();
  await expect(own.getByText('Hidden', { exact: true })).toBeVisible();
  await expect(observed).toHaveCount(0);
  const alias = (await own
    .getByText(/^Participant \d{3} · You$/)
    .textContent())!.split(' · ')[0]!;
  await capture('guest-presence-consent.png', guest);
  await own.getByRole('button', { name: 'Show me here' }).click();
  await expect(own.getByText('Visible here', { exact: true })).toBeVisible();
  await expect(observed).toBeVisible({ timeout: 15000 });
  await observed.click();
  const others = sheet(viewer);
  await expect(others.getByRole('list')).toContainText(alias);
  await expect(
    others.getByRole('button', { name: 'Show me here' }),
  ).toHaveCount(0);
  await expect(
    viewer.getByText('Private draft while checking who is here'),
  ).toHaveCount(0);
  await capture('viewer-presence-roster.png', viewer);
  await own.getByRole('button', { name: 'Hide me' }).click();
  await expect(own.getByText('Hidden', { exact: true })).toBeVisible();
  await expect(observed).toHaveCount(0, { timeout: 15000 });
  await expect(others).toHaveCount(0);
  await guest.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await expect(reply).toHaveValue('Private draft while checking who is here');
  await reply.fill('');
  await opener.click();
  await expect(shareTyping).not.toBeChecked();
  await own.getByRole('button', { name: 'Show me here' }).click();
  await expect(observed).toBeVisible({ timeout: 15000 });
  await observed.click();
  await expect(others.getByRole('list')).toContainText(alias);

  // Keep the Viewer online. A locally cleared roster alone cannot prove
  // that the host expired the visit when the departure request failed.
  const commenter = guest.context();
  await commenter.setOffline(true);
  try {
    await expect(own).toHaveCount(0);
    const roster = (empty: boolean) =>
      viewer.waitForResponse(
        async (response) => {
          if (
            !response.ok() ||
            response.request().method() !== 'GET' ||
            !new URL(response.url()).pathname.endsWith('/presence')
          )
            return false;
          const { data } = await response.json();
          return empty
            ? data.people.length === 0
            : data.people.some(
                (person: { label: string }) => person.label === alias,
              );
        },
        { timeout: empty ? 45_000 : 15_000 },
      );
    const active = await roster(false);
    const expired = await roster(true);
    expect(expired.url()).toBe(active.url());
    await expect(observed).toHaveCount(0);
    await expect(others).toHaveCount(0);
    await expect(viewer.getByRole('tab', { name: 'Brief' })).toBeVisible();
  } finally {
    await commenter.setOffline(false);
  }
  await expect(opener).toBeVisible({ timeout: 15_000 });
  await opener.click();
  await expect(own.getByText('Hidden', { exact: true })).toBeVisible();
  await expect(observed).toHaveCount(0);
  await expect(shareTyping).not.toBeChecked();
  await shareTyping.check();
  await own.getByRole('button', { name: 'Show me here' }).click();
  await expect(observed).toBeVisible({ timeout: 15_000 });
  await guest.keyboard.press('Escape');
  const activity = viewer.getByRole('status', { name: 'Typing activity' });
  await expect(activity).toBeEmpty();
  const privateText = 'Unsent launch note 🪶';
  const start = guest.waitForResponse((response) => {
    const request = response.request();
    if (
      request.method() !== 'POST' ||
      !new URL(response.url()).pathname.endsWith('/presence')
    )
      return false;
    const value = request.postDataJSON();
    return value.command === 'typing' && value.typing === true;
  });
  await reply.focus();
  await reply.fill(privateText);
  const response = await start;
  expect(response.status()).toBe(200);
  expect(Object.keys(response.request().postDataJSON()).sort()).toEqual([
    'command',
    'generation',
    'leaseId',
    'sequence',
    'typing',
    'visitId',
  ]);
  await expect(activity).toHaveText(`${alias} is typing…`);
  await expect(viewer.getByText(privateText)).toHaveCount(0);
  await expect(reply).toBeFocused();
  await capture('viewer-typing.png', viewer);
  await reply.press('Tab');
  await expect(activity).toBeEmpty();
  await expect(reply).toHaveValue(privateText);
  await guest
    .getByRole('button', { name: 'Visible here', exact: true })
    .click();
  await expect(shareTyping).toBeChecked();
  await toggle(false);
  await expect(own).toHaveCount(0, { timeout: 15000 });
  await expect(observed).toHaveCount(0, { timeout: 15000 });
  await expect(guest.getByRole('button', { name: 'Visible here' })).toHaveCount(
    0,
  );
  await expect(reply).toBeEditable();
  await expect(reply).toHaveValue(privateText);
  await reply.fill('');
}
