import { expect, type Page, type Request } from '@playwright/test';
import {
  deleteAgent,
  seedAgent,
  waitForAgentRemoved,
  waitForSeededAgent,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  test,
} from './helpers/authenticated-request';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';

/**
 * E6 — making a skill runnable as a `/command`, against a REAL Station.
 *
 * `tests/skills.spec.ts` already covers the switch and the Commands catalogue
 * with `page.route` fixtures; this file deliberately does not repeat that. It
 * covers the two claims a mocked skills API cannot make:
 *
 *  1. the composer offers the new `/command` — the surface `useSlashCommands`
 *     builds from the live skills catalogue, one route away from the switch
 *     that created it;
 *  2. a command word nobody can type is REFUSED, with the naming rule
 *     (`SKILL_COMMAND_NAME_PATTERN`, `packages/contracts/src/skill-command.ts`)
 *     said out loud. The server already refuses it — the claim under test is
 *     that the person who pressed Save is told.
 *
 * Live, so it is `shared-instance-exclusive`: the skill is created and deleted
 * through `POST/DELETE /api/skills/local` on the instance under test.
 */

const SKILL = 'e2e-command-skill';
const COMMAND = 'e2e-command-skill';
const BODY = 'Ship {{ticket}} now';
const UNTYPABLE_WORD = 'Ship It';
const NAMING_MESSAGE = /lowercase letters, digits and dashes/i;

async function seedSkill(request: AuthenticatedE2ERequest): Promise<void> {
  await request.delete(`/api/skills/${SKILL}`);
  const created = await request.post('/api/skills/local', {
    data: { name: SKILL, description: 'E2E command skill', body: BODY },
  });
  expect(created.ok()).toBe(true);
  const body = (await created.json()) as { success?: boolean; error?: string };
  expect(
    body.success,
    `seeding the skill failed: ${body.error ?? 'no reason given'}`,
  ).toBe(true);
}

const CHAT_AGENT_SLUG = 'e2e-command-surface-chat';
const CHAT_AGENT_NAME = 'E2E Command Surface Chat';
const MODEL_CONNECTION = 'e2e-command-surface-model';
const MODEL = 'command-surface:latest';
const INITIAL_REPLY = 'The command surface test is ready.';

async function seedChatAgent(
  request: AuthenticatedE2ERequest,
  modelOrigin: string,
): Promise<void> {
  const connection = await request.post('/api/connections', {
    data: {
      id: MODEL_CONNECTION,
      kind: 'model',
      type: 'ollama',
      name: 'Command surface model',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: modelOrigin, defaultModel: MODEL },
    },
  });
  expect(connection.ok(), await connection.text()).toBe(true);
  await deleteAgent(request, CHAT_AGENT_SLUG);
  await waitForAgentRemoved(request, CHAT_AGENT_SLUG);
  await seedAgent(request, {
    slug: CHAT_AGENT_SLUG,
    name: CHAT_AGENT_NAME,
    prompt: 'You are the command-surface chat fixture.',
    execution: { modelConnectionId: MODEL_CONNECTION, modelId: MODEL },
  });
  await waitForSeededAgent(request, CHAT_AGENT_SLUG);
}

async function openSkill(page: Page): Promise<void> {
  await page.goto('/skills');
  await page.waitForSelector('.split-pane', { timeout: 20_000 });
  await page
    .locator('.split-pane__item')
    .filter({ hasText: SKILL })
    .first()
    .click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: 'Body', exact: true }),
  ).toHaveValue(BODY, {
    timeout: 20_000,
  });
}

/** The detail pane's Save, never the phone footer's — both are named "Save". */
function detailSave(page: Page) {
  return page
    .locator('.split-pane__right')
    .getByRole('button', { name: 'Save', exact: true });
}

test.describe('Skill commands', () => {
  test.beforeEach(async ({ authenticatedRequest }) => {
    await seedSkill(authenticatedRequest);
  });

  test.afterEach(async ({ authenticatedRequest }) => {
    await authenticatedRequest.delete(`/api/skills/${SKILL}`);
    await deleteAgent(authenticatedRequest, CHAT_AGENT_SLUG);
    await waitForAgentRemoved(authenticatedRequest, CHAT_AGENT_SLUG);
  });

  test('turning the command switch on puts /<command> in the chat composer', async ({
    page,
    authenticatedRequest,
  }) => {
    test.setTimeout(120_000);

    await openSkill(page);

    await page
      .getByRole('switch', { name: 'Runnable as a slash command' })
      .click();
    // Offered to every agent without a second press.
    await expect(
      page.getByRole('switch', { name: 'Offer to every agent' }),
    ).toBeChecked();
    await detailSave(page).click();

    // The server is the authority on whether it is a command now.
    await expect
      .poll(
        async () => {
          const response = await authenticatedRequest.get(
            `/api/skills/${SKILL}`,
          );
          const body = (await response.json()) as {
            data?: { command?: { enabled?: boolean; global?: boolean } };
          };
          return body.data?.command;
        },
        { timeout: 20_000 },
      )
      .toMatchObject({ enabled: true, global: true });

    const model = await startOllamaFixture(MODEL, undefined, INITIAL_REPLY);
    try {
      await seedChatAgent(authenticatedRequest, model.origin);
      await page.goto(`/agents/${CHAT_AGENT_SLUG}`);
      const launch = page.getByRole('button', { name: 'Chat', exact: true });
      await expect(launch).toBeVisible({ timeout: 20_000 });
      await launch.click();

      const draft = page
        .getByRole('region', { name: 'New chat', exact: true })
        .getByRole('form', { name: 'Start work', exact: true });
      await expect(
        draft.getByRole('button', {
          name: `${CHAT_AGENT_NAME} · ${MODEL}`,
          exact: true,
        }),
      ).toBeVisible();
      await draft
        .getByRole('textbox', {
          name: 'What would you like done?',
          exact: true,
        })
        .fill('Start the command surface test.');
      await draft.getByRole('button', { name: 'Start', exact: true }).click();
      await expect(
        page
          .getByRole('log', { name: 'Conversation transcript', exact: true })
          .getByText(INITIAL_REPLY, { exact: true }),
      ).toBeVisible({ timeout: 20_000 });

      const composer = page.getByPlaceholder(/^Write a message/);
      await composer.click();
      await composer.pressSequentially('/');
      await expect(
        page
          .getByRole('listbox', { name: 'Suggestions' })
          .getByText(`/${COMMAND}`, { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
    } finally {
      await authenticatedRequest.delete(`/api/connections/${MODEL_CONNECTION}`);
      await closeFixtureServer(model.server);
    }
  });

  test('a command word nobody can type is refused, and the refusal says the naming rule', async ({
    page,
  }) => {
    await openSkill(page);

    await page
      .getByRole('switch', { name: 'Runnable as a slash command' })
      .click();
    await page.locator('#skill-command-name').fill(UNTYPABLE_WORD);

    // The half under test: the person is told, in the words of the rule they
    // broke. A refusal nobody sees leaves the editor advertising
    // "Type /Ship It in chat" for a command that does not exist.
    await expect(page.getByText(NAMING_MESSAGE).first()).toBeVisible({
      timeout: 10_000,
    });

    // …and nothing on the page claims the refused word is typable.
    await expect(page.getByText(`Type /${UNTYPABLE_WORD} in chat`)).toHaveCount(
      0,
    );

    // archive#3737 landed the rule as ONE derivation shared by the HTTP
    // schema and this field, so the refusal now happens at the field: Save
    // sends nothing, and the 400 this test used to wait for is unreachable
    // from here. The claim is unchanged — the person is told what they broke.
    // Requests, not responses, and recorded before the click: a refused Save
    // that still sent a PUT is caught however late its response would land.
    const isSkillWrite = (request: Request) =>
      request.method() === 'PUT' &&
      new URL(request.url()).pathname === `/api/skills/${SKILL}`;
    const writes: string[] = [];
    page.on('request', (request) => {
      if (isSkillWrite(request)) writes.push(request.postData() ?? '');
    });
    await detailSave(page).click();
    await expect(page.getByText(NAMING_MESSAGE).first()).toBeVisible({
      timeout: 10_000,
    });

    // A deterministic settle: a typable word's Save is the NEXT write, so a
    // PUT sent by the refused Save would already be recorded ahead of it.
    await page.locator('#skill-command-name').fill(COMMAND);
    const typableWrite = page.waitForRequest(isSkillWrite);
    await detailSave(page).click();
    await typableWrite;
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0]).command).toMatchObject({ name: COMMAND });
  });
});

test.describe('Skill commands at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ authenticatedRequest }) => {
    await seedSkill(authenticatedRequest);
  });

  test.afterEach(async ({ authenticatedRequest }) => {
    await authenticatedRequest.delete(`/api/skills/${SKILL}`);
  });

  test('the command switch and its command word are usable on a phone', async ({
    page,
    authenticatedRequest,
  }) => {
    await openSkill(page);

    await page
      .getByRole('switch', { name: 'Runnable as a slash command' })
      .click();
    await expect(page.locator('#skill-command-name')).toBeVisible();
    await expect(page.getByText(`Type /${COMMAND} in chat`)).toBeVisible();

    const noHorizontalScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(noHorizontalScroll).toBe(true);

    await detailSave(page).click();
    await expect
      .poll(
        async () => {
          const response = await authenticatedRequest.get(
            `/api/skills/${SKILL}`,
          );
          const body = (await response.json()) as {
            data?: { command?: { enabled?: boolean } };
          };
          return body.data?.command?.enabled === true;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
  });
});

test('phone import keeps files after a refusal and replaces the preview with per-file results', async ({
  page,
  authenticatedRequest,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const name = 'e2e-release-readiness-with-a-long-name-and-a-source-badge';
  const filename = `${name}.md`;
  const files = [
    {
      name: filename,
      mimeType: 'text/markdown',
      buffer: Buffer.from('Review this release'),
    },
    { name: 'empty.md', mimeType: 'text/markdown', buffer: Buffer.from('\n') },
  ];
  const endpoint = '/api/skills/import';
  const attempts: unknown[] = [];
  page.on('request', (request) => {
    if (
      new URL(request.url()).pathname === endpoint &&
      request.method() === 'POST'
    )
      attempts.push(request.postDataJSON());
  });
  await page.route(
    `**${endpoint}`,
    (route) =>
      route.fulfill({
        status: 400,
        json: {
          success: false,
          error: 'Validation failed',
          details: {
            formErrors: [],
            fieldErrors: { files: ['Try importing your files again.'] },
          },
        },
      }),
    { times: 1 },
  );
  await page.goto('/skills');
  await page.getByRole('button', { name: 'New skill' }).click();
  await page.getByRole('menuitem', { name: 'Import a .md file' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import skills' });
  await dialog.locator('input[type=file]').setInputFiles(files);
  const submit = dialog.getByRole('button', { name: 'Import 2' });
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'Try importing your files again.',
  );
  await expect(dialog.getByText(filename, { exact: true })).toBeVisible();
  const expectFilesToFit = async () => {
    const list = dialog.locator('.skill-import__preview-list');
    await expect(list).toBeVisible();
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  };
  await expectFilesToFit();
  expect(attempts).toHaveLength(1);
  try {
    const response = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === endpoint &&
        response.request().method() === 'POST',
    );
    await submit.click();
    const result = await response;
    expect(result.status(), await result.text()).toBe(207);
    await expect(dialog.getByText('empty.md — File has no body')).toBeVisible();
    await expect(
      dialog.getByText(`${filename} — imported as ${name}`),
    ).toBeVisible();
    await expectFilesToFit();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    expect(attempts).toEqual([attempts[0], attempts[0]]);
    await expect(submit).toHaveCount(0);
    await expect(dialog.getByText('2 files to import')).toHaveCount(0);
    await dialog.getByRole('button', { name: `Open ${name}` }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole('region', { name: 'Rendered Markdown preview' }),
    ).toHaveText('Review this release');
    await page.getByRole('button', { name: /Back to list/ }).click();
    await page.reload();
    const row = page.getByRole('button', { name, exact: true });
    await expect(row).toHaveText(name);
    await row.press('Enter');
    await expect(
      page.getByRole('region', { name: 'Rendered Markdown preview' }),
    ).toHaveText('Review this release');
    await expect(
      page.getByRole('button', { name: 'Edit', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: /Back to list/ }).click();
    await expect(row).toBeVisible();
  } finally {
    const cleanup = await authenticatedRequest.delete(`/api/skills/${name}`);
    expect.soft(cleanup.ok()).toBe(true);
  }
});

test('an imported skill named new opens its saved body separately from Write one', async ({
  page,
  authenticatedRequest,
}) => {
  await page.goto('/skills');
  const create = page.getByRole('button', { name: 'New skill' });
  await create.click();
  await page.getByRole('menuitem', { name: 'Import a .md file' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import skills' });
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'new.MD',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Instructions for new'),
  });
  await dialog.getByRole('button', { name: 'Import 1' }).click();
  const open = dialog.getByRole('button', { name: 'Open new', exact: true });
  await expect(open).toBeVisible();
  try {
    await open.click();
    const body = page.getByRole('region', {
      name: 'Rendered Markdown preview',
    });
    await expect(body).toHaveText('Instructions for new');
    await page.reload();
    await expect(body).toHaveText('Instructions for new');
    await create.click();
    await page.getByRole('menuitem', { name: 'Write one' }).click();
    await expect(
      page.getByRole('button', { name: 'Create', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('textbox', { name: 'Body', exact: true }),
    ).toHaveValue('');
  } finally {
    const cleanup = await authenticatedRequest.delete('/api/skills/new');
    expect.soft(cleanup.ok()).toBe(true);
  }
});
