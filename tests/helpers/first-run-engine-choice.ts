import { expect, type Page } from '@playwright/test';

/**
 * First-run Home for a Station with no engine installed and none that can run
 * chats (`first-run-05`, `docs/design/first-release-first-run.md`): the one real
 * decision comes first, as three cards and nothing picked, and the composer
 * waits below it and says why.
 *
 * Two journeys land here and share this contract: the screenshot gallery's
 * Station (no Claude Code or Codex, no provider) and the first-run suite's
 * (`STATION_E2E_FIRST_RUN` turns host discovery off, so nothing is found and no
 * provider is configured until the journey adds one).
 *
 * The composer's own "Start your first conversation" heading is not drawn here
 * (the cards hold the page's heading), and the plain ways on shrink to the two
 * that leave this choice: "Add a project" and "Change default" wait until an
 * engine is installed.
 */
export async function assertFirstRunEngineChoice(
  page: Page,
  options: { timeout?: number } = {},
): Promise<void> {
  const { timeout } = options;
  const choice = page.getByTestId('home-engine-choice');
  await expect(
    choice.getByRole('heading', {
      name: 'Pick what will do the work',
      level: 1,
    }),
  ).toBeVisible({ timeout });
  await expect(choice).toContainText(/none are on .+ yet/);
  for (const name of ['Claude Code', 'Codex', /^Station.s own engine$/])
    await expect(
      choice.getByRole('heading', { name, level: 2, exact: true }),
    ).toBeVisible();
  // Station's own engine needs nothing installed, so its card always has its
  // one action; the two installable cards' buttons depend on what the host
  // reports it can install, which is not this screen's subject.
  await expect(
    choice.getByRole('button', { name: 'Connect a provider', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Start your first conversation' }),
  ).toHaveCount(0);
  await expect(page.getByRole('heading', { name: "What's next?" })).toHaveCount(
    0,
  );
  // The composer is there, disabled, with the reason beside Start.
  const composer = page.getByRole('form', { name: 'Start work' });
  await expect(
    composer.getByText('Choose an engine above to start'),
  ).toBeVisible();
  await expect(
    composer.getByRole('button', { name: 'Start', exact: true }),
  ).toBeDisabled();
  // What this state offers instead of the usual three links: look again, or
  // read about every engine Station supports.
  const nextSteps = page.getByRole('navigation', { name: 'Next steps' });
  await expect(
    nextSteps.getByRole('button', {
      name: 'Already installed one? Check again',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    nextSteps.getByRole('button', {
      name: 'See every engine Station supports',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    nextSteps.getByRole('button', { name: 'Add a project', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
