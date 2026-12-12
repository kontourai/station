import {
  AGENT_AUDIENCE_VERSION,
  AGENT_SHARED_TURNS_VERSION,
} from '@kontourai/station-contracts/agent';
import { isSharedResultRef } from '@kontourai/station-contracts/task-room-work';
import {
  changeProjectAccess,
  getProjectAccess,
} from '@kontourai/station-sdk/project-access-client';
import { expect, type Page } from '@playwright/test';

// Opt-in only. This journey makes two real requests with synthetic input.
// The ordinary guest suite must never use an operator's installed model.
export async function exerciseGuestAgentHandoff(input: {
  api: string;
  slug: string;
  taskId: string;
  shareId: string;
  modelId: string;
  guest: Page;
  viewer: Page;
  operatorHeaders: Record<string, string>;
  operatorOptions: NonNullable<Parameters<typeof getProjectAccess>[2]>;
  capture(name: string, page: Page): Promise<void>;
}) {
  const {
    api,
    slug,
    taskId,
    shareId,
    modelId,
    guest,
    viewer,
    operatorHeaders,
    operatorOptions,
    capture,
  } = input;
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
    role: 'viewer' | 'commenter' | 'contributor',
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
  const configured = await configure('/agents', 'POST', {
    name: 'Release editor',
    project: slug,
    prompt:
      'Write one Markdown sentence using the rollout schedule in the Brief. Always include the day and time. Apply the requested changes. Return only the answer.',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-permission',
      permission: 'execute',
    },
    execution: {
      modelConnectionId: provider.id,
      sharedTurns: {
        version: AGENT_SHARED_TURNS_VERSION,
        mode: 'model-only',
        allowedModelIds: [modelId],
      },
    },
  });
  expect(configured.slug).toBeTruthy();
  await choice(true);
  for (const page of [guest, viewer]) {
    expect((await read(page, capability)).status).toBe(404);
    expect((await read(page, publications)).status).toBe(404);
  }
  const first = await role(guest, 'contributor');
  const second = await role(viewer, 'contributor');
  expect(first).not.toEqual(second);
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
          agents: [{ agentId: configured.slug, modelIds: [modelId] }],
        },
      },
    });
    await page.reload();
    await ask(page).click({ timeout: 20000 });
  }
  const send = async (page: Page, text: string) => {
    await page.getByRole('textbox', { name: 'Ask about this Task' }).fill(text);
    const submitted = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === `${room}/agent-requests/shared`,
    );
    await page
      .getByRole('button', { name: 'Send to agent', exact: true })
      .click();
    const response = await submitted;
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
  await send(guest, 'Write the rollout window in one sentence.');
  const original = await inspect(viewer, 1);
  expect(await inspect(guest, 1)).toEqual(original);
  await viewer.getByRole('button', { name: 'Refine this answer' }).click();
  await send(
    viewer,
    'Keep the same schedule. Begin with the exact words Support confirmed.',
  );
  const revision = await inspect(guest, 2);
  expect(revision.text).toMatch(/Support confirmed/i);
  expect(revision.reference.turnId).not.toBe(original.reference.turnId);
  expect(revision.reference.originSessionId).toBe(
    original.reference.originSessionId,
  );
  expect(await inspect(viewer, 2)).toEqual(revision);
  await role(viewer, 'viewer');
  expect((await read(viewer, publications)).status).toBe(404);
  expect((await read(guest, publications)).status).toBe(200);
  await expect(ask(viewer)).toHaveCount(0, { timeout: 15000 });
  await expect(
    viewer.getByRole('region', { name: 'Published answer' }),
  ).toHaveCount(0);
  await expect(ask(guest)).toBeVisible();
  await role(guest, 'commenter');
  await choice(false);
  for (const page of [guest, viewer]) {
    await page.reload();
    await expect(
      page.getByText('The rollout is now scheduled for Friday at 11 am.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(ask(page)).toHaveCount(0);
  }
}
