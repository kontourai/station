import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { claudeAttachedThreadId } from '../src-server/providers/sessions/claude-transcript-session-source.js';
import { authenticatedE2EFetch } from './helpers/authenticated-request';
import { buildCodexRolloutFixture } from './helpers/codex-rollout-fixture';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  installMockOrchestrationSse,
  seedOrchestrationRoutes,
} from './helpers/orchestration';

const API = resolveE2EApiBase();
const PROJECT_SLUG = 'external-session-follow-e2e';
const EXTERNAL_SESSION_ID = 'claude-terminal-follow-e2e';
const THREAD_ID = claudeAttachedThreadId(EXTERNAL_SESSION_ID);
const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR;

let workspaceDir: string;
let transcriptPath: string;

const ATTACHED_MOBILE_THREAD_ID = 'external:claude:terminal-mobile';
const ADOPTED_MOBILE_THREAD_ID = 'station-child-mobile';

function jsonl(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

async function deleteProject(): Promise<void> {
  await authenticatedE2EFetch(`${API}/api/projects/${PROJECT_SLUG}`, {
    method: 'DELETE',
  }).catch(() => undefined);
}

async function waitForAttachedSession(): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await authenticatedE2EFetch(
          `${API}/api/orchestration/session-board/projects/${PROJECT_SLUG}`,
        );
        const result = (await response.json()) as {
          success?: boolean;
          data?: Array<{ sessionId?: string; controlMode?: string }>;
        };
        return result.data?.find((item) => item.sessionId === THREAD_ID)
          ?.controlMode;
      },
      { timeout: 15_000 },
    )
    .toBe('read-only-attached');
}

async function returnToMobileChat(page: Page) {
  const dock = page.getByRole('region', { name: 'Chat dock', exact: true });
  await dock
    .getByRole('button', { name: 'Actions for Chats', exact: true })
    .click();
  await page
    .getByRole('menuitem', { name: 'Back to chat', exact: true })
    .click();
}

test('enables external Codex continuation only after a completed source turn is observed', async ({
  page,
}) => {
  const codexHome = process.env.CODEX_HOME;
  if (!codexHome || process.env.STATION_E2E_RUNNER !== '1') {
    throw new Error(
      'The managed E2E runner must supply an isolated CODEX_HOME.',
    );
  }
  const workspace = mkdtempSync(join(tmpdir(), 'station-codex-follow-ui-'));
  const slug = 'codex-session-follow-e2e';
  const fixtureInput = {
    nativeSessionId: '0199a001-0000-7000-8000-000000000004',
    cwd: workspace,
    createdAt: '2026-09-06T12:00:00.000Z',
    model: 'gpt-5.6-sol',
  };
  const firstTurn = {
    turnId: 'first',
    prompt: 'Inspect Codex workspace first',
    assistantText: 'Codex activity is visible.',
  };
  const initialFixture = buildCodexRolloutFixture({
    ...fixtureInput,
    turns: [{ ...firstTurn, status: 'in-progress' }],
  });
  const completedFixture = buildCodexRolloutFixture({
    ...fixtureInput,
    turns: [
      { ...firstTurn, status: 'completed' },
      {
        turnId: 'second',
        prompt: 'Inspect Codex workspace second',
        assistantText: 'Appended Codex activity is visible.',
        status: 'completed',
      },
    ],
  });
  const sourcePath = join(codexHome, initialFixture.relativePath);
  mkdirSync(dirname(sourcePath), { recursive: true });
  const created = await authenticatedE2EFetch(`${API}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Codex Session Follow E2E',
      slug,
      workingDirectory: workspace,
    }),
  });
  try {
    expect(created.ok).toBe(true);
    const initial = initialFixture.content;
    writeFileSync(sourcePath, initial);
    let threadId = '';
    await expect
      .poll(
        async () => {
          const response = await authenticatedE2EFetch(
            `${API}/api/orchestration/session-board/projects/${slug}`,
          );
          expect(response.ok).toBe(true);
          const result = (await response.json()) as {
            data?: Array<{ sessionId?: string; controlMode?: string }>;
          };
          const attached = result.data?.find((row) =>
            row.sessionId?.startsWith('external:codex:'),
          );
          threadId = attached?.sessionId ?? '';
          return attached?.controlMode;
        },
        { timeout: 15_000 },
      )
      .toBe('read-only-attached');
    await page.goto(
      `/?surface=activity&session=${encodeURIComponent(threadId)}`,
    );
    const detail = page.getByTestId('session-detail');
    await expect(detail).toContainText('Inspect Codex workspace first');
    await expect(detail).toContainText('Codex activity is visible.');
    const initialAnswer = detail.getByText('Codex activity is visible.', {
      exact: true,
    });
    await initialAnswer.scrollIntoViewIfNeeded();
    await expect(initialAnswer).toBeInViewport();
    // #3552: continuing starts from the ordinary chat composer, which
    // waits for a completed source turn.
    await expect(
      detail.getByRole('textbox', { name: 'Message' }),
    ).toBeDisabled();
    await expect(detail).toContainText(
      'No completed source turn is available for continuation.',
    );

    const rejected = await authenticatedE2EFetch(
      `${API}/api/orchestration/commands`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'adoptSession',
          sourceThreadId: threadId,
        }),
      },
    );
    expect(rejected.ok).toBe(false);
    expect(JSON.stringify(await rejected.json())).toContain(
      'completed turn are required for this continuation',
    );
    expect(completedFixture.content.startsWith(initial)).toBe(true);
    const appended = completedFixture.content.slice(initial.length);
    appendFileSync(sourcePath, appended);
    await expect(
      detail.getByText('Appended Codex activity is visible.', { exact: true }),
    ).toHaveCount(1, { timeout: 15_000 });
    await expect(
      detail.getByRole('textbox', { name: 'Message' }),
    ).toBeEnabled();
    expect(readFileSync(sourcePath, 'utf8')).toBe(initial + appended);
    await page.setViewportSize({ width: 320, height: 720 });
    await returnToMobileChat(page);
    const mobileComposer = detail.getByRole('textbox', { name: 'Message' });
    await expect(mobileComposer).toBeInViewport();
    await expect(mobileComposer).toBeEnabled();
  } finally {
    await authenticatedE2EFetch(`${API}/api/projects/${slug}`, {
      method: 'DELETE',
    });
    rmSync(sourcePath, { force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});

async function mockMobileAdoption(page: Page) {
  const source = {
    threadId: ATTACHED_MOBILE_THREAD_ID,
    provider: 'claude',
    attachedSource: {
      kind: 'claude-transcript',
      externalSessionId: 'mobile-source',
      affinity: { kind: 'fixture-home', ref: 'verified-mobile-home' },
    },
    controlMode: 'read-only-attached',
    status: 'ready',
    lifecycleState: 'needs_input',
    createdAt: '2026-07-22T12:00:00.000Z',
    updatedAt: '2026-07-22T12:00:00.000Z',
    isLoaded: true,
    isPersisted: true,
    eventCount: 2,
    projectSlug: 'dev',
  };
  const child = {
    ...source,
    threadId: ADOPTED_MOBILE_THREAD_ID,
    controlMode: 'station-owned',
    delegation: {
      taskId: 'task:station-child-mobile',
      environmentId: 'env-current',
      environmentName: 'Current environment',
      projectSlug: 'dev',
      mode: 'isolated-child',
    },
    eventCount: 0,
    createdAt: '2026-07-22T12:01:00.000Z',
    updatedAt: '2026-07-22T12:01:00.000Z',
  };
  let sessions = [source];
  let listRequests = 0;
  let flowRequests = 0;
  const commands: Array<Record<string, unknown>> = [];

  await installMockOrchestrationSse(page);
  await seedOrchestrationRoutes(page);
  // This fixture exercises the already-bound starter's ordinary adoption
  // path. An unbound real starter cannot resolve this authored source.
  await page.route('**/api/starter-work/continue-session', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          state: 'bound',
          binding: {
            schemaVersion: 1,
            starterId: 'continue-session',
            targetRef: { kind: 'session', id: ATTACHED_MOBILE_THREAD_ID },
            operationId: 'starter-session:mobile-fixture',
            boundAt: '2026-07-22T12:00:00.000Z',
          },
        },
      },
    }),
  );
  await page.route('**/api/projects/dev/workflow/tasks', (route) =>
    route.fulfill({
      json: { success: true, data: [] },
    }),
  );
  await page.route('**/api/orchestration/sessions/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/orchestration/sessions/read-model') {
      listRequests += 1;
      return route.fulfill({
        json: { success: true, data: sessions },
      });
    }
    if (
      path ===
      `/api/orchestration/sessions/${ADOPTED_MOBILE_THREAD_ID}/flow-run`
    ) {
      flowRequests += 1;
      const verifying = flowRequests > 1;
      return route.fulfill({
        json: {
          success: true,
          data: {
            runId: 'run-adopted-mobile',
            definitionId: 'station-delivery',
            cwd: '/tmp/dev',
            run: {
              runId: 'run-adopted-mobile',
              dir: '/tmp/dev/.kontourai/flow/runs/run-adopted-mobile',
              definition: {},
              state: {
                status: 'running',
                current_step: verifying ? 'verify' : 'execute',
              },
              manifest: {},
              openGates: [
                {
                  id: verifying ? 'acceptance' : 'execute-gate',
                  step: verifying ? 'verify' : 'execute',
                },
              ],
            },
          },
        },
      });
    }
    const threadId = decodeURIComponent(path.split('/').at(-1) ?? '');
    const session = sessions.find(
      (candidate) => candidate.threadId === threadId,
    );
    return route.fulfill({
      status: session ? 200 : 404,
      json: session
        ? { success: true, data: { session, events: [] } }
        : { success: false, error: 'Session not found' },
    });
  });
  await page.route('**/api/orchestration/commands', (route) => {
    const command = route.request().postDataJSON() as Record<string, unknown>;
    commands.push(command);
    if (command.type === 'adoptSession') {
      sessions = [source, child];
      return route.fulfill({
        status: 201,
        json: { success: true, data: child },
      });
    }
    return route.fulfill({
      status: 400,
      json: { success: false, error: 'Unexpected command' },
    });
  });

  // The mounted attachment uses the bounded history reader, even before it
  // has a Station-owned conversation. Model the authored source's window.
  await page.route(
    `**/api/orchestration/sessions/${encodeURIComponent(ATTACHED_MOBILE_THREAD_ID)}/event-window**`,
    async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      const events = [
        { method: 'turn.started', prompt: 'Inspect the mobile fixture.' },
        {
          method: 'content.text-delta',
          itemId: 'mobile-answer',
          delta: 'Imported mobile answer.',
        },
        {
          method: 'turn.completed',
          finishReason: 'stop',
          outputText: 'Imported mobile answer.',
        },
      ];
      return route.fulfill({
        json: {
          success: true,
          data: {
            protocolVersion: 1,
            session: source,
            events: events.map((event, index) => ({
              sequence: index + 1,
              event: {
                ...event,
                provider: 'claude',
                threadId: ATTACHED_MOBILE_THREAD_ID,
                turnId: 'mobile-source-turn',
                eventId: `mobile-source-${index + 1}`,
                createdAt: '2026-07-22T12:00:00.000Z',
              },
            })),
            hasMore: false,
            watermark: events.length,
          },
        },
      });
    },
  );

  return {
    commands,
    flowRequestCount: () => flowRequests,
    listRequestCount: () => listRequests,
  };
}

test.describe
  .serial('External Claude terminal session follow', () => {
    test.beforeAll(async () => {
      if (!claudeConfigDir) {
        throw new Error(
          'CLAUDE_CONFIG_DIR is required so this E2E uses an isolated transcript root.',
        );
      }

      workspaceDir = mkdtempSync(join(tmpdir(), 'station-external-session-'));
      const transcriptDirectory = join(
        claudeConfigDir,
        'projects',
        'external-session-e2e',
      );
      mkdirSync(transcriptDirectory, { recursive: true });
      transcriptPath = join(
        transcriptDirectory,
        `${EXTERNAL_SESSION_ID}.jsonl`,
      );

      await deleteProject();
      const response = await authenticatedE2EFetch(`${API}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'External Session Follow E2E',
          slug: PROJECT_SLUG,
          workingDirectory: workspaceDir,
        }),
      });
      const result = (await response.json()) as { success?: boolean };
      expect(response.ok).toBe(true);
      expect(result.success).toBe(true);
    });

    test.afterAll(async () => {
      await deleteProject();
      if (workspaceDir) rmSync(workspaceDir, { recursive: true, force: true });
    });

    test('discovers, opens, and follows a terminal transcript without exposing mutation controls', async ({
      page,
    }) => {
      // The server is already running before this file appears: discovery must
      // follow a newly-created external transcript rather than bootstrap state.
      writeFileSync(
        transcriptPath,
        [
          {
            type: 'user',
            uuid: 'user-initial',
            sessionId: EXTERNAL_SESSION_ID,
            cwd: workspaceDir,
            timestamp: '2026-07-22T12:00:00.000Z',
            message: { role: 'user', content: 'Inspect the workspace' },
          },
          {
            type: 'assistant',
            uuid: 'assistant-initial',
            sessionId: EXTERNAL_SESSION_ID,
            timestamp: '2026-07-22T12:00:01.000Z',
            message: {
              content: [{ type: 'text', text: 'The workspace is ready.' }],
            },
          },
        ]
          .map(jsonl)
          .join(''),
      );

      await waitForAttachedSession();

      // The project board is the Console work-item projection now; attached
      // runtime sessions live on the provider-neutral Sessions surface.
      await page.goto(
        `/?surface=activity&session=${encodeURIComponent(THREAD_ID)}`,
      );
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === '/' && url.searchParams.get('dock') === 'open',
      );

      const detail = page.getByTestId('session-detail');
      await expect(detail).toHaveClass(/sessions-detail--read-only/);
      await expect(detail).toContainText('Inspect the workspace');
      await expect(detail).toContainText('The workspace is ready.');
      await expect(page.getByTestId('session-transcript')).toBeVisible();

      const rejection = await authenticatedE2EFetch(
        `${API}/api/orchestration/sessions/${encodeURIComponent(THREAD_ID)}/lifecycle`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            state: 'blocked',
            reason: 'manual_update',
            message: 'Try to take over',
          }),
        },
      );
      expect(rejection.status).toBe(400);
      await expect(rejection.json()).resolves.toMatchObject({
        success: false,
        error: 'Attached sessions are read-only.',
      });

      const urlBeforeAppend = page.url();
      appendFileSync(
        transcriptPath,
        [
          {
            type: 'user',
            uuid: 'user-appended',
            sessionId: EXTERNAL_SESSION_ID,
            cwd: workspaceDir,
            timestamp: '2026-07-22T12:00:02.000Z',
            message: { role: 'user', content: 'What changed?' },
          },
          {
            type: 'assistant',
            uuid: 'assistant-appended',
            sessionId: EXTERNAL_SESSION_ID,
            timestamp: '2026-07-22T12:00:03.000Z',
            message: {
              content: [
                { type: 'text', text: 'The appended turn is visible.' },
              ],
            },
          },
        ]
          .map(jsonl)
          .join(''),
      );

      await expect(
        detail.getByText('The appended turn is visible.', { exact: true }),
      ).toHaveCount(1, { timeout: 15_000 });
      expect(page.url()).toBe(urlBeforeAppend);

      await page.setViewportSize({ width: 320, height: 720 });
      await returnToMobileChat(page);
      await expect(detail).toBeVisible();
      // Read only: Continue in Station is the one action; nothing here
      // acts on the source session.
      await expect(
        detail.getByRole('button', {
          name: /approve|decline|stop|resume|retry|delegate/i,
        }),
      ).toHaveCount(0);
      await expect(
        detail.getByRole('textbox', { name: 'Message' }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    });
  });

test('opens an attached session in the normal mobile chat without adopting before continuation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const fixture = await mockMobileAdoption(page);
  await page.goto(
    `/?surface=activity&session=${encodeURIComponent(ATTACHED_MOBILE_THREAD_ID)}`,
  );
  const detail = page.getByTestId('session-detail');
  await expect(detail).toHaveClass(/sessions-detail--read-only/);
  await expect(
    detail.getByText('Imported mobile answer.', { exact: true }),
  ).toHaveCount(1);
  await expect(
    page
      .getByRole('region', { name: 'Chat dock', exact: true })
      .getByRole('button', { name: 'Chats', exact: true }),
  ).toBeVisible();
  const composer = detail.getByPlaceholder('Message…', { exact: true });
  await expect(composer).toBeVisible();
  await composer.fill('UI audit draft — do not send.');
  expect(fixture.commands).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await composer.fill('');
});
