import { expect, type Page } from '@playwright/test';
import {
  deleteAgent,
  readAgent,
  seedAgent,
  seedAgentEditorProvider,
  waitForAgentRemoved,
  waitForSeededAgent,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  test,
} from './helpers/authenticated-request';

/**
 * E4 — "Copy an existing agent" (`reports/agents-lane/DESIGN.md` §4):
 * "pick one → everything pre-filled, name '<original> copy'".
 *
 * The load-bearing half is what is NOT copied. `cloneableAgentFields`
 * (`src-ui/src/views/agent-editor/agentsViewUtils.ts`) whitelists the fields a
 * clone inherits, and `execution.credentialProfileRef` — which account of the
 * bound engine the agent runs on (archive#3530) — is deliberately outside it.
 * A copy that inherited it would silently run on somebody else's enrolled
 * account, which is exactly the kind of thing a green "the form pre-filled"
 * assertion would not notice. So the proof is a read of the PERSISTED record
 * through `GET /api/agents/:slug` after the create, not a read of the form.
 */

const SOURCE_SLUG = 'e2e-copy-source';
const SOURCE_NAME = 'E2E Copy Source';
const SOURCE_PROMPT = 'You are the copy source agent.';
const SOURCE_DESCRIPTION = 'Seeded source for the copy journey.';
const CREDENTIAL_REF = 'e2e-credential-profile-must-not-copy';
const COPY_SLUG = `${SOURCE_SLUG}-copy`;

let fixtureProvider:
  | Awaited<ReturnType<typeof seedAgentEditorProvider>>
  | undefined;

async function seedSource(request: AuthenticatedE2ERequest): Promise<void> {
  fixtureProvider = await seedAgentEditorProvider(request);
  await deleteAgent(request, COPY_SLUG);
  await deleteAgent(request, SOURCE_SLUG);
  await seedAgent(request, {
    slug: SOURCE_SLUG,
    name: SOURCE_NAME,
    prompt: SOURCE_PROMPT,
    description: SOURCE_DESCRIPTION,
    execution: {
      modelConnectionId: fixtureProvider.modelConnectionId,
      modelId: fixtureProvider.modelId,
      approvalMode: 'auto',
      credentialProfileRef: CREDENTIAL_REF,
    },
  });
  await waitForSeededAgent(request, SOURCE_SLUG);
  // The seed only counts if the server actually persisted the credential
  // binding: a source without one cannot prove the copy dropped it.
  const source = await readAgent(request, SOURCE_SLUG);
  expect(
    source.execution?.credentialProfileRef,
    'the source agent did not persist a credential profile, so this journey cannot prove a copy drops it',
  ).toBe(CREDENTIAL_REF);
}

async function pickCopySource(page: Page): Promise<void> {
  await page.goto('/agents/new');
  const dialog = page.getByRole('dialog', { name: 'New agent' });
  await dialog
    .getByRole('button', { name: 'Copy an agent' })
    .click({ timeout: 20_000 });
  const picker = dialog.getByLabel('Agent to copy');
  await expect(
    picker.getByRole('option', { name: SOURCE_NAME, exact: true }),
  ).toHaveCount(1);
  await picker.selectOption(SOURCE_SLUG);
  await expect(dialog.getByText(/Station · Fixture provider/)).toBeVisible({
    timeout: 20_000,
  });
}

test.describe('New agent — Copy an existing agent', () => {
  test.beforeEach(async ({ authenticatedRequest }) => {
    await seedSource(authenticatedRequest);
  });

  test.afterEach(async ({ authenticatedRequest }) => {
    await deleteAgent(authenticatedRequest, COPY_SLUG);
    await deleteAgent(authenticatedRequest, SOURCE_SLUG);
    await fixtureProvider?.close();
    fixtureProvider = undefined;
  });

  for (const outcome of ['deleted', 'replaced'] as const) {
    test(`Back to agents refreshes a source ${outcome} before live updates connect`, async ({
      page,
      authenticatedRequest,
    }) => {
      // Hold only the event subscription. Both clients use real Station reads.
      let resume!: () => void;
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let waiting = false;
      await page.route(
        /\/api\/orchestration\/events(?:\?|$)/,
        async (route) => {
          waiting = true;
          await gate;
          await route.continue();
        },
      );
      try {
        await page.goto('/agents');
        const source = page.getByRole('link', {
          name: SOURCE_NAME,
          exact: true,
        });
        await expect(source).toBeVisible({ timeout: 20_000 });
        await expect.poll(() => waiting).toBe(true);
        const removed = await authenticatedRequest.delete(
          `/agents/${SOURCE_SLUG}`,
        );
        expect(removed.ok()).toBe(true);
        await waitForAgentRemoved(authenticatedRequest, SOURCE_SLUG);
        await source.click();
        const back = page.getByRole('button', { name: 'Back to agents' });
        await expect(back).toBeVisible({ timeout: 20_000 });
        await expect(
          page.getByText('Agent not found', { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Chat', exact: true }),
        ).toHaveCount(0);

        const replacement = 'Replacement writer';
        if (outcome === 'replaced') {
          await seedAgent(authenticatedRequest, {
            slug: SOURCE_SLUG,
            name: replacement,
          });
          await waitForSeededAgent(authenticatedRequest, SOURCE_SLUG);
        }
        const read = page.waitForResponse(
          (response) => new URL(response.url()).pathname === '/api/agents',
        );
        await back.click();
        expect((await read).ok()).toBe(true);
        await expect(page).toHaveURL(/\/agents$/);
        await expect(source).toHaveCount(0);
        const current = page.locator(`a[href="/agents/${SOURCE_SLUG}"]`);
        if (outcome === 'replaced') {
          await expect(current).toHaveAccessibleName(replacement);
        } else {
          await expect(current).toHaveCount(0);
        }
      } finally {
        resume();
      }
    });
  }

  test('the clone is named "<original> copy", carries the authored fields, and carries no credential binding', async ({
    page,
    authenticatedRequest,
  }) => {
    await pickCopySource(page);

    await expect(page.getByLabel('Name', { exact: true })).toHaveValue(
      `${SOURCE_NAME} copy`,
    );
    await expect(page.getByLabel('What should it do?')).toHaveValue(
      SOURCE_PROMPT,
    );
    await page
      .getByRole('dialog', { name: 'New agent' })
      .getByRole('button', { name: 'Create', exact: true })
      .click();
    await page.waitForURL(new RegExp(`/agents/${COPY_SLUG}\\?created=1$`), {
      timeout: 30_000,
    });

    const clone = await readAgent(authenticatedRequest, COPY_SLUG);
    expect(clone.name).toBe(`${SOURCE_NAME} copy`);
    expect(clone.prompt).toBe(SOURCE_PROMPT);
    expect(clone.description).toBe(SOURCE_DESCRIPTION);
    expect(clone.execution?.credentialProfileRef).toBeUndefined();

    // And the source is untouched — a copy that moved the binding instead of
    // dropping it would satisfy the assertion above.
    const source = await readAgent(authenticatedRequest, SOURCE_SLUG);
    expect(source.execution?.credentialProfileRef).toBe(CREDENTIAL_REF);
  });
});

test.describe('New agent — Copy an existing agent at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ authenticatedRequest }) => {
    await seedSource(authenticatedRequest);
  });

  test.afterEach(async ({ authenticatedRequest }) => {
    await deleteAgent(authenticatedRequest, COPY_SLUG);
    await deleteAgent(authenticatedRequest, SOURCE_SLUG);
    await fixtureProvider?.close();
    fixtureProvider = undefined;
  });

  test('a phone pins Create and lets the author cancel or confirm deleting just the copy', async ({
    page,
    authenticatedRequest,
  }) => {
    await pickCopySource(page);

    await expect(page.getByLabel('Name', { exact: true })).toHaveValue(
      `${SOURCE_NAME} copy`,
    );
    const noHorizontalScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(noHorizontalScroll).toBe(true);
    const dialog = page.getByRole('dialog', { name: 'New agent' });
    const box = await dialog.boundingBox();
    const create = await dialog
      .getByRole('button', { name: 'Create', exact: true })
      .boundingBox();
    expect(box?.width).toBe(390);
    expect(box?.height).toBeGreaterThan(810);
    expect((create?.y ?? 0) + (create?.height ?? 0)).toBeGreaterThan(790);

    await page
      .getByRole('dialog', { name: 'New agent' })
      .getByRole('button', { name: 'Create', exact: true })
      .click();
    await page.waitForURL(new RegExp(`/agents/${COPY_SLUG}\\?created=1$`), {
      timeout: 30_000,
    });

    const clone = await readAgent(authenticatedRequest, COPY_SLUG);
    expect(clone.name).toBe(`${SOURCE_NAME} copy`);
    expect(clone.execution?.credentialProfileRef).toBeUndefined();

    const footer = page.locator('.detail-header__mobile-footer');
    const more = footer.getByRole('button', { name: 'More agent actions' });
    const confirm = page.getByRole('alertdialog', { name: 'Delete agent' });
    const openDelete = async () => {
      await more.tap();
      await page.getByRole('menuitem', { name: 'Delete' }).tap();
      await expect(confirm).toContainText(`"${SOURCE_NAME} copy"`);
    };
    await expect(more).toBeInViewport({ ratio: 1 });
    await openDelete();
    const cancel = confirm.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeFocused();
    await cancel.tap();
    await expect(more).toBeFocused();
    expect(await readAgent(authenticatedRequest, COPY_SLUG)).toMatchObject({
      name: clone.name,
      prompt: SOURCE_PROMPT,
    });

    await openDelete();
    await confirm.getByRole('button', { name: 'Delete', exact: true }).tap();
    await expect(page).toHaveURL(/\/agents$/);
    await waitForAgentRemoved(authenticatedRequest, COPY_SLUG);
    const removed = await authenticatedRequest.get(`/api/agents/${COPY_SLUG}`);
    expect(removed.status()).toBe(404);
    const source = await readAgent(authenticatedRequest, SOURCE_SLUG);
    expect(source.prompt).toBe(SOURCE_PROMPT);
    expect(source.execution?.credentialProfileRef).toBe(CREDENTIAL_REF);

    await page.goto('/agents/station');
    await expect(
      footer.getByRole('button', { name: 'Duplicate' }),
    ).toBeVisible();
    await expect(more).toHaveCount(0);
  });
});
