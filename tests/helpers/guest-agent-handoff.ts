import {
  isSharedResultRef,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import {
  changeProjectAccess,
  getProjectAccess,
} from '@kontourai/station-sdk/project-access-client';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './fixture-audit';
import { exerciseAnswerReview } from './guest-answer-review';

// Opt-in only. This journey makes two real requests with synthetic input.
// The ordinary guest suite must never use an operator's installed model.
export async function exerciseGuestAgentHandoff(input: {
  startedAt: number;
  api: string;
  slug: string;
  taskId: string;
  shareId: string;
  modelId: string;
  operator: Page;
  guest: Page;
  viewer: Page;
  operatorHeaders: Record<string, string>;
  operatorOptions: NonNullable<Parameters<typeof getProjectAccess>[2]>;
  capture(
    name: string,
    page: Page,
    options?: { fullPage: boolean },
  ): Promise<void>;
}) {
  const {
    api,
    slug,
    taskId,
    shareId,
    modelId,
    operator,
    guest,
    viewer,
    operatorHeaders,
    operatorOptions,
    capture,
  } = input;
  const throttled: string[] = [];
  for (const page of [guest, viewer]) {
    page.on('response', (response) => {
      if (
        response.status() === 429 &&
        new URL(response.url()).pathname === '/api/account-auth/session'
      )
        throttled.push(page === guest ? 'writer' : 'reviewer');
    });
  }
  const room = `/api/tasks/${encodeURIComponent(taskId)}/room`;
  const publication = `?share=${encodeURIComponent(shareId)}`;
  const capability = `${room}/agent-requests/shared-capabilities${publication}`;
  const publications = `${room}/agent-results/shared${publication}`;
  async function configure(path: string, method: string, body: object) {
    const response = await fetch(api + path, {
      method,
      headers: operatorHeaders,
      body: JSON.stringify(body),
    });
    const value = await response.json();
    expect(response.ok, `${method} ${path} returned ${response.status}`).toBe(
      true,
    );
    expect(value.success).toBe(true);
    return value.data;
  }
  const choice = (enabled: boolean) =>
    configure('/api/feature-previews/shared-task-agents', 'PUT', { enabled });
  const read = (page: Page, path: string) =>
    page.evaluate(async (path) => {
      const reply = await fetch(path);
      return { status: reply.status, body: await reply.json() };
    }, path);
  const role = async (
    page: Page,
    role: 'viewer' | 'commenter' | 'contributor' | 'admin',
  ) => {
    const principalId = (await read(page, '/api/account-auth/session')).body
      .data.principal.id;
    const access = await getProjectAccess(api, slug, operatorOptions);
    const person = access.members.find(
      (member) => member.principal.id === principalId,
    );
    if (!person) throw Error('Missing account in Project');
    await changeProjectAccess(
      api,
      slug,
      {
        kind: 'change-member',
        scope: access.scope,
        principalId,
        revision: person.revision,
        role,
        status: 'active',
      },
      operatorOptions,
    );
    return principalId;
  };
  expect(await read(guest, capability)).toMatchObject({
    status: 404,
    body: { code: 'feature_preview_disabled' },
  });
  const provider = await configure('/api/providers', 'POST', {
    name: 'Local pilot',
    type: 'ollama',
    enabled: true,
    capabilities: ['llm'],
    config: {},
  });
  expect(provider.id).toBeTruthy();
  await choice(true);
  await viewer.evaluate(() => {
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify({ version: 2, values: { theme: 'dark' } }),
    );
  });
  const setup = await operator.context().newPage();
  const agentId = 'release-editor';
  try {
    await setup.goto(
      new URL(
        `/projects/${encodeURIComponent(slug)}/edit?section=agents`,
        operator.url(),
      ).href,
    );
    await setup
      .getByRole('button', { name: 'Set up', exact: true })
      .click({ timeout: 20000 });
    const dialog = setup.getByRole('dialog', { name: 'Shared Task agent' });
    await expect(dialog).toBeVisible();
    await dialog
      .getByLabel('Ollama connection')
      .selectOption({ label: 'Local pilot' });
    await dialog.getByLabel('Model', { exact: true }).selectOption(modelId);
    await dialog.getByLabel('Agent name').fill('Release editor');
    await dialog
      .getByLabel('Instructions', { exact: true })
      .fill(
        'Write one Markdown sentence using the rollout schedule in the Brief. Always include the day and time. Apply the requested changes. Return only the answer.',
      );
    for (const width of [390, 1440]) {
      await setup.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      expect(
        await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await capture(`shared-agent-setup-${width}.png`, setup);
    }
    const saved = setup.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/agents',
    );
    await dialog.getByRole('button', { name: 'Create agent' }).click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        slug: agentId,
        project: slug,
        audience: { kind: 'project-permission', permission: 'execute' },
        execution: {
          modelConnectionId: provider.id,
          modelId,
          sharedTurns: { mode: 'model-only', allowedModelIds: [modelId] },
        },
      },
    });
    await expect(dialog).toHaveCount(0);
    await expect(
      setup.getByText('Release editor', { exact: true }).first(),
    ).toBeVisible();
  } finally {
    await setup.close();
  }
  for (const page of [guest, viewer]) {
    expect((await read(page, capability)).status).toBe(404);
    expect((await read(page, publications)).status).toBe(404);
  }
  const first = await role(guest, 'contributor');
  const second = await role(viewer, 'admin');
  const decisions = `${room}/agent-decisions/shared${publication}`;
  expect((await read(viewer, decisions)).status).toBe(404);
  await configure('/api/feature-previews/task-review', 'PUT', {
    enabled: true,
  });
  expect(await read(viewer, decisions)).toMatchObject({
    status: 200,
    body: { data: { canApprove: true, accepted: [] } },
  });
  expect(await read(guest, decisions)).toMatchObject({
    status: 200,
    body: { data: { canApprove: false, accepted: [] } },
  });
  expect(first).not.toEqual(second);
  const reviewedDefinitions = new Map<Page, string>();
  const ask = (page: Page) =>
    page.getByRole('button', { name: 'Ask agent', exact: true });
  for (const page of [guest, viewer]) {
    const allowed = await read(page, capability);
    expect(allowed).toMatchObject({
      status: 200,
      body: {
        success: true,
        data: {
          kind: 'available',
          agents: [{ agentId, modelIds: [modelId] }],
        },
      },
    });
    const fingerprint = allowed.body.data.agents[0].definitionFingerprint;
    expect(fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    reviewedDefinitions.set(page, fingerprint);
    await page.reload();
    await ask(page).click({ timeout: 20000 });
    expect(throttled).toEqual([]);
    await expect(
      page
        .getByRole('tabpanel')
        .getByText('The rollout is now scheduled for Friday at 11 am.', {
          exact: true,
        }),
    ).toBeVisible();
  }
  const send = async (page: Page, text: string, review = false) => {
    const field = page.getByRole('textbox', {
      name: review ? 'Instructions for agent' : 'Ask about this Task',
    });
    await field.fill(text);
    const sendButton = page.getByRole('button', {
      name: review ? 'Send feedback' : 'Send to agent',
      exact: true,
    });
    await expect(sendButton).toBeEnabled();
    if (!review)
      for (const width of [390, 1440]) {
        await page.setViewportSize({
          width,
          height: width === 390 ? 844 : 900,
        });
        await expect(field).toHaveValue(text);
        await expect
          .poll(() =>
            field.evaluate(
              (node) => node.scrollHeight <= node.clientHeight + 1,
            ),
          )
          .toBe(true);
        expect(throttled).toEqual([]);
        const inputBox = await field.boundingBox();
        const sendBox = await sendButton.boundingBox();
        if (!inputBox || !sendBox)
          throw Error('Missing shared request controls');
        const rightInset =
          inputBox.x + inputBox.width - (sendBox.x + sendBox.width);
        expect(rightInset).toBeGreaterThanOrEqual(-1);
        expect(rightInset).toBeLessThanOrEqual(16);
        if (width === 390) {
          expect(sendBox.width).toBeGreaterThanOrEqual(44);
          expect(sendBox.height).toBeGreaterThanOrEqual(44);
        }
        expect(sendBox.x + sendBox.width).toBeLessThanOrEqual(width);
        await capture(
          `shared-agent-${page === guest ? 'ask' : 'refine'}-${width}.png`,
          page,
        );
      }
    const submitted = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === `${room}/agent-requests/shared`,
    );
    await sendButton.click();
    const response = await submitted;
    const input = response.request().postDataJSON();
    expect(input.expectedDefinitionFingerprint).toBe(
      reviewedDefinitions.get(page),
    );
    if (review) {
      expect(input.review).toEqual([
        {
          threadId: expect.any(String),
          ordinal: 1,
          body: 'Begin with the exact words Support confirmed.',
        },
      ]);
      expect(JSON.stringify(input)).not.toContain(
        'Unselected note: Pineapple.',
      );
    }
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { kind: 'accepted', replayed: false },
    });
  };
  const inspect = async (page: Page, ordinal: number) => {
    const mine = (page === guest) === (ordinal === 1);
    const button = page.getByRole('button', {
      name: `Answer ${ordinal} · ${mine ? 'You' : 'Teammate'}`,
      exact: true,
    });
    await expect(button).toBeVisible({ timeout: 315000 });
    await button.click();
    const answer = page.getByRole('region', { name: 'Published answer' });
    await expect(answer).toContainText(/Friday/i);
    await expect(answer).toContainText(/11/);
    const records = await read(page, publications);
    expect(records.status).toBe(200);
    const results = records.body.data;
    expect(results).toHaveLength(ordinal);
    const selected = results[ordinal - 1];
    expect(isSharedResultRef(selected.reference)).toBe(true);
    expect(selected.requesterId).toBe(ordinal === 1 ? first : second);
    expect(Object.keys(selected).sort()).toEqual([
      'agentId',
      'modelId',
      'reference',
      'requesterId',
    ]);
    await capture(
      `shared-agent-${ordinal}-${page === guest ? 'writer' : 'reviewer'}.png`,
      page,
    );
    return { reference: selected.reference, text: await answer.textContent() };
  };
  const setupComplete = Date.now();
  await send(guest, 'Write the rollout window in one sentence.');
  const original = await inspect(viewer, 1);
  expect(await inspect(guest, 1)).toEqual(original);
  expect(original.text).not.toMatch(/Support confirmed|Pineapple/i);
  const checkOriginal = await exerciseAnswerReview(guest, viewer, capture);
  for (const [page, theme] of [
    [guest, 'light'],
    [viewer, 'dark'],
  ] as const) {
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const activate = (control: Locator) =>
      page === viewer ? control.tap() : control.click();
    await activate(page.getByRole('button', { name: 'Select feedback' }));
    const choose = page.getByRole('dialog', { name: 'Select feedback' });
    await expect(choose.getByRole('checkbox')).toHaveCount(2);
    await activate(
      choose.getByRole('checkbox', { name: /Begin with the exact words/ }),
    );
    await activate(choose.getByRole('button', { name: 'Preview' }));
    const dialog = page.getByRole('dialog', { name: 'Review request' });
    await expect(dialog).toContainText(
      'Begin with the exact words Support confirmed.',
    );
    await expect(dialog).not.toContainText('Unselected note: Pineapple.');
    await activate(dialog.getByText('Task brief and selected answer'));
    await expect(dialog).toContainText(/Friday/i);
    const target = dialog.getByText(`${agentId} · ${modelId}`, { exact: true });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await expect(target).toHaveText(`${agentId} · ${modelId}`, {
        useInnerText: true,
      });
      await expect(target).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() =>
          dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
        )
        .toBe(true);
      await capture(`review-preview-${width}-${theme}.png`, page, {
        fullPage: false,
      });
    }
    if (page === guest) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await dialog.getByRole('button', { name: 'Back', exact: true }).click();
      await choose.getByRole('button', { name: 'Cancel' }).click();
      await expect(choose).toHaveCount(0);
    }
  }
  const preview = viewer.getByRole('dialog', { name: 'Review request' });
  expect((await read(guest, publications)).body.data).toHaveLength(1);
  await expect(
    guest.getByRole('button', { name: 'Accept this answer' }),
  ).toHaveCount(0);
  const guestLink = guest.url();
  const operatorLink = operator.url();
  await Promise.all([guest.goto('about:blank'), operator.goto('about:blank')]);
  const away = Date.now();
  await send(
    viewer,
    'Apply the selected feedback exactly. Keep the same day and time.',
    true,
  );
  const requested = Date.now();
  await expect(preview).toHaveCount(0);
  const followRevision = async (page: Page, author: 'you' | 'teammate') => {
    const thread = page.getByRole('article', { name: 'Thread 1 · open' });
    const link = thread.getByRole('button', { name: 'View answer 2' });
    await expect(link).toBeVisible({ timeout: 315000 });
    await expect(thread).toContainText(`Requested by ${author}`);
    await expect(thread).toContainText(agentId);
    await capture(`review-linked-${author}.png`, page);
    await link.click();
    await expect(
      page.getByRole('region', { name: 'Published answer' }),
    ).toContainText(/Support confirmed/i);
    const back = page.getByRole('button', {
      name: 'Back to comments on answer 1',
    });
    await expect(back).toBeVisible();
    await capture(`review-return-${author}.png`, page);
    if (page === viewer) await back.tap();
    else await back.press('Enter');
    await expect(thread).toBeFocused();
    await expect(thread).toContainText(
      'Begin with the exact words Support confirmed.',
    );
    await expect(link).toBeVisible();
    await expect(back).toHaveCount(0);
    await link.click();
  };
  await followRevision(viewer, 'you');
  const revision = await inspect(viewer, 2);
  expect(revision.text).toMatch(/^\s*Support confirmed/i);
  expect(revision.text).not.toMatch(/Pineapple/i);
  expect(revision.reference.turnId).not.toBe(original.reference.turnId);
  expect(revision.reference.originSessionId).toBe(
    original.reference.originSessionId,
  );
  await checkOriginal();
  await viewer.getByRole('button', { name: 'Answer 2 · You' }).click();
  const accept = viewer.getByRole('button', { name: 'Accept this answer' });
  await expect(accept).toBeVisible();
  const decide = (reference: typeof revision.reference) =>
    viewer.evaluate(
      async ({ path, expectedActorId, reference }) => {
        const response = await fetch(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedActorId, reference }),
        });
        return { status: response.status, body: await response.json() };
      },
      { path: decisions, expectedActorId: second, reference },
    );
  expect((await decide(original.reference)).status).toBe(404);
  for (const theme of ['light', 'dark'] as const) {
    await viewer.evaluate(
      (theme) =>
        localStorage.setItem(
          'station-device-settings-v1',
          JSON.stringify({ version: 2, values: { theme } }),
        ),
      theme,
    );
    await viewer.reload();
    await expect(viewer.locator('html')).toHaveAttribute('data-theme', theme);
    await ask(viewer).click({ timeout: 20000 });
    expect(await inspect(viewer, 2)).toEqual(revision);
    await viewer.getByText('Answer details', { exact: true }).click();
    const details = viewer
      .locator('dl')
      .filter({ hasText: 'Independent checks' });
    await expect(
      details.getByText('None attached', { exact: true }),
    ).toBeVisible();
    for (const width of [390, 1440]) {
      await viewer.setViewportSize({
        width,
        height: width === 390 ? 844 : 900,
      });
      await accept.scrollIntoViewIfNeeded();
      await expect(accept).toBeInViewport();
      expect((await accept.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      expect(
        await viewer.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await capture(`accept-answer-${theme}-${width}.png`, viewer, {
        fullPage: false,
      });
    }
  }
  await accept.press('Enter');
  await expect(
    viewer.getByText('Accepted by you', { exact: true }),
  ).toBeVisible();
  const decided = Date.now();
  const saved = await read(viewer, decisions);
  expect(saved.status).toBe(200);
  const receipts = saved.body.data.accepted;
  expect(receipts).toEqual([
    {
      reference: revision.reference,
      approverId: second,
      acceptedAt: expect.any(String),
    },
  ]);
  expect(await decide(revision.reference)).toMatchObject({
    status: 200,
    body: { data: receipts[0] },
  });
  expect((await read(viewer, decisions)).body.data.accepted).toEqual(receipts);
  await guest.goto(guestLink);
  await ask(guest).click({ timeout: 20000 });
  await guest.getByRole('button', { name: 'Open accepted answer 2' }).click();
  await expect(
    guest.getByText('Accepted by a teammate', { exact: true }),
  ).toBeVisible();
  if (!revision.text) throw new Error('Missing reviewed answer');
  await expect(
    guest.getByRole('region', { name: 'Published answer' }),
  ).toHaveText(revision.text);
  expect((await read(guest, decisions)).body.data.accepted).toEqual(receipts);
  await capture('accepted-answer-return.png', guest);
  await guest.getByRole('button', { name: 'Answer 1 · You' }).click();
  await guest.getByRole('button', { name: 'Comments · 1' }).click();
  await followRevision(guest, 'teammate');
  expect(await inspect(guest, 2)).toEqual(revision);
  await operator.goto(operatorLink);
  await operator
    .getByRole('tab', { name: 'Conversation', exact: true })
    .click();
  // The other account must land on the quoted thread, even after a newer
  // answer arrives. Follow the same URL again after losing execute access.
  await guest.bringToFront();
  await guest
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(guest.url()).origin,
    });
  await guest.getByRole('button', { name: 'Answer 1 · You' }).click();
  await guest.getByRole('button', { name: /^Comments/ }).click();
  await guest.getByRole('button', { name: 'Copy link to thread 1' }).click();
  await expect(
    guest.getByText(/^(Copied · This computer only|Link copied)$/),
  ).toBeVisible();
  const copied = new URL(
    await guest.evaluate(() => navigator.clipboard.readText()),
  );
  expect(copied.origin).toBe(new URL(viewer.url()).origin);
  expect(copied.pathname).toBe('/account');
  expect(copied.search).toBe('');
  const fragment = new URLSearchParams(copied.hash.slice(1));
  expect([...fragment.keys()]).toEqual(['project', 'share', 'discussion']);
  expect(fragment.get('share')).toBe(shareId);
  expect(fragment.get('discussion')).toMatch(/^[a-f0-9]{64}$/);
  const taskBookmark = viewer.url();
  await viewer.bringToFront();
  await viewer.goto('about:blank');
  await viewer.goto(copied.href);
  const linked = viewer.getByRole('article', { name: 'Thread 1 · open' });
  await expect(linked).toBeFocused({ timeout: 20000 });
  await expect(linked).toContainText(
    'Begin with the exact words Support confirmed.',
  );
  await expect(
    linked.getByRole('button', { name: 'View answer 2' }),
  ).toBeVisible();
  await expect(
    viewer.getByRole('region', { name: 'Published answer' }),
  ).toContainText(/Friday/i);
  await expect(linked).toBeFocused();
  await capture('discussion-link.png', viewer);
  const otherVersion = viewer.getByText('Another version was accepted', {
    exact: true,
  });
  await expect(otherVersion).toBeVisible();
  await expect(
    viewer.getByRole('article', { name: 'Thread 1 · open' }),
  ).toContainText('Begin with the exact words Support confirmed.');
  await role(viewer, 'viewer');
  await expect(otherVersion).toHaveCount(0, { timeout: 15000 });
  expect((await decide(revision.reference)).status).toBe(404);
  expect((await read(viewer, decisions)).status).toBe(404);
  await expect(
    viewer.getByText('Accepted by you', { exact: true }),
  ).toHaveCount(0, { timeout: 15000 });
  expect((await read(viewer, publications)).status).toBe(404);
  expect((await read(guest, publications)).status).toBe(200);
  await expect(ask(viewer)).toHaveCount(0, { timeout: 15000 });
  await expect(
    viewer.getByRole('region', { name: 'Published answer' }),
  ).toHaveCount(0);
  await expect(
    viewer.getByRole('region', { name: 'Answer comments' }),
  ).toHaveCount(0);
  await expect(
    viewer.getByText('Begin with the exact words Support confirmed.', {
      exact: true,
    }),
  ).toHaveCount(0);
  await viewer.goto('about:blank');
  await viewer.goto(copied.href);
  await expect(
    viewer.getByText('This discussion is unavailable.', { exact: true }),
  ).toBeVisible({ timeout: 20000 });
  await expect(linked).toHaveCount(0);
  await expect(ask(viewer)).toHaveCount(0);
  await expect(ask(guest)).toBeVisible();
  const history = await read(viewer, `${room}/history`);
  expect(history.status).toBe(200);
  expect(history.body.data.kind).toBe('available');
  expect(JSON.stringify(history.body.data)).not.toContain('Support confirmed');
  // Return through the guest navigation. The withdrawal check below uses
  // the Task bookmark independently of the denied discussion link.
  await viewer
    .getByRole('button', { name: 'Shared Tasks', exact: true })
    .click();
  await viewer
    .getByRole('button', { name: /Review the launch checklist/ })
    .click();
  await expect(viewer).toHaveURL(taskBookmark);
  // Only the operator can stop offering this Agent. Check a still-authorized
  // Contributor before any preview, account or role is changed.
  const settings = await operator.context().newPage();
  try {
    await settings.goto(
      new URL(
        `/projects/${encodeURIComponent(slug)}/edit?section=agents`,
        operator.url(),
      ).href,
    );
    await settings
      .getByRole('button', { name: 'Manage models' })
      .click({ timeout: 20000 });
    const dialog = settings.getByRole('dialog', { name: 'Shared Task models' });
    await expect(
      dialog.getByRole('checkbox', { name: modelId, exact: true }),
    ).toBeChecked();
    for (const width of [390, 1440]) {
      await settings.setViewportSize({ width, height: 900 });
      expect(
        await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await capture(`shared-models-${width}.png`, settings);
    }
    await dialog.getByRole('button', { name: 'Turn off…' }).click();
    const confirm = settings.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    expect((await read(guest, capability)).status).toBe(200);
    const saved = settings.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === `/agents/${agentId}`,
    );
    await confirm
      .getByRole('button', { name: 'Turn off', exact: true })
      .click();
    const response = await saved;
    const result = await response.json();
    expect(result.success).toBe(true);
    // A persisted edit can defer runtime activation. Check the effective
    // guest capability below even when the operator save was accepted.
    if (response.status() === 202) {
      expect(result.configurationActivation?.status).toBe('pending');
    } else {
      expect(response.status()).toBe(200);
    }
    expect(result.data.execution).toMatchObject({
      modelId,
      modelConnectionId: provider.id,
    });
    expect(result.data.execution).not.toHaveProperty('sharedTurns');
    await expect(
      settings.getByRole('button', { name: 'Set up', exact: true }),
    ).toBeVisible();
    const past = await read(guest, capability);
    expect(past.status).toBe(200);
    expect(past.body.data).toEqual({
      version: TASK_ROOM_SHARED_WORK_VERSION,
      kind: 'unavailable',
      reason: 'agent',
    });
    const retained = await read(guest, publications);
    expect(retained.status).toBe(200);
    expect(
      retained.body.data.map((row: { reference: unknown }) => row.reference),
    ).toEqual([original.reference, revision.reference]);
    await guest.reload();
    await expect(
      guest.getByRole('textbox', { name: 'Reply to this Task' }),
    ).toBeVisible();
    await expect(ask(guest)).toHaveCount(0);
    const archive = guest.getByRole('button', { name: 'Past answers' });
    await archive.press('Enter');
    await guest.getByRole('button', { name: 'Answer 2 · Teammate' }).click();
    const published = guest.getByRole('region', { name: 'Published answer' });
    await expect(published).toContainText(/Support confirmed/i);
    await expect(
      guest.getByRole('button', { name: 'Refine', exact: true }),
    ).toHaveCount(0);
    await expect(
      guest.getByRole('textbox', { name: 'Ask about this Task' }),
    ).toHaveCount(0);
    await guest.getByRole('button', { name: 'Answer 1 · You' }).click();
    await guest.getByRole('button', { name: 'Comments · 1' }).click();
    await expect(published).toContainText(/Friday/i);
    await expect(
      guest.getByRole('article', { name: 'Thread 1 · open' }),
    ).toContainText('Unselected note: Pineapple.');
    await expect(
      guest.getByRole('button', {
        name: /Add comment|Select feedback|Resolve/,
      }),
    ).toHaveCount(0);
    await capture('past-answers.png', guest);
    await guest.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(
      guest.getByRole('textbox', { name: 'Reply to this Task' }),
    ).toBeEditable();
  } finally {
    await settings.close();
  }
  expect(throttled).toEqual([]);
  await role(guest, 'commenter');
  await configure('/api/feature-previews/task-review', 'PUT', {
    enabled: false,
  });
  await choice(false);
  const metrics = {
    setupMs: setupComplete - input.startedAt,
    firstRevisionRequestMs: requested - away,
    acceptanceMs: decided - away,
    decisions: receipts.length,
  };
  await test.info().attach('handoff-metrics', {
    body: JSON.stringify(metrics),
    contentType: 'application/json',
  });
  const brief = 'The rollout is now scheduled for Friday at 11 am.';
  const documentPath = `/api/projects/${encodeURIComponent(slug)}/shared-work/${encodeURIComponent(taskId)}/document`;
  for (const page of [guest, viewer]) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (reply) => {
          const url = new URL(reply.url());
          return (
            reply.request().method() === 'GET' &&
            url.pathname === documentPath &&
            url.searchParams.get('share') === shareId
          );
        },
        { timeout: 15_000 },
      ),
      page.reload(),
    ]);
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        kind: 'snapshot',
        project: { slug },
        task: { id: taskId },
        text: brief,
      },
    });
    await expect(
      page
        .getByRole('tabpanel', { name: 'Brief' })
        .getByText(brief, { exact: true }),
    ).toBeVisible();
    await expect(ask(page)).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Past answers' }),
    ).toHaveCount(0);
  }
  expect(throttled).toEqual([]);
  return metrics;
}
