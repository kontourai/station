import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import type { ProviderDurabilityProfile } from '@kontourai/station-contracts/provider';
import { expect, type Page, type Route, type TestInfo } from '@playwright/test';
import { createAuthenticatedE2ERequest } from './helpers/authenticated-request';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';

/*
 * One capability contract across new chat, reply, steer and queue: a start
 * composer attaches and dictates like the chat composer, its files reach the
 * new chat's first send through the same staging, and a running turn keeps
 * attach usable while saying why files cannot steer or queue. The runtime is
 * mocked at HTTP: the foreground send is acknowledged and its turn never
 * completes, so the chat stays mid-turn (the pending-message-queue harness).
 */

const PROJECT = {
  id: 'p-default',
  slug: 'station',
  name: 'Default',
  description: 'Default project',
  hasWorkingDirectory: false,
  layoutCount: 0,
  hasKnowledge: false,
};

const LONG_MODEL_NAME =
  'CODEX (ATTIC-MEDIA PROXY) / GPT 6.1 Sol with an intentionally long display label';

const AGENTS = [
  {
    slug: 'codex',
    // Long on purpose: the composer's Agent chip must end it in an ellipsis
    // inside the chip on a phone, not run it under the caret.
    name: 'Codex · via CLIProxyAPI (remote-host · Claude + Codex)',
    description: 'Direct chat using Codex (remote-host proxy).',
    source: 'local',
    execution: {
      agentConnectionId: 'codex',
      modelId: 'gpt-6.1-sol',
    },
  },
];

// A 1x1 PNG: real image bytes, so the composer's own intake reads it.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const NOTES = {
  name: 'notes.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('build log excerpt\n'),
};
const SHOT = { name: 'shot.png', mimeType: 'image/png', buffer: PNG_1X1 };

function json(body: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

function read(data: unknown) {
  return (route: Route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json({ success: true, data }))
      : rejectUnexpectedFixtureRequest(route);
}

async function seedRoutes(
  page: Page,
  executionRequests: Array<Record<string, unknown>>,
  textOnly = false,
  declaredProfile: ProviderDurabilityProfile | null = STEERING_ENGINE_DURABILITY,
  projectionWait?: Promise<void>,
  blockedRecovery = false,
  continueOnRecovery?: Record<string, unknown>,
) {
  await page.addInitScript((project) => {
    localStorage.setItem('lastProject', project);
    localStorage.removeItem('recentAgents');
  }, PROJECT.slug);
  const prepared = new Map<string, Record<string, unknown>>();
  // Either fixture stops the started turn on a usage limit.
  const stopped = blockedRecovery || continueOnRecovery !== undefined;
  if (continueOnRecovery) {
    // The server's shapes: `{ recovery }` from the banner read, and the
    // enrolled accounts from the access:manage `continue-on` leaf.
    await page.route('**/api/orchestration/sessions/*/usage-limit', (route) =>
      route.fulfill(
        json({ success: true, data: { recovery: continueOnRecovery } }),
      ),
    );
    await page.route(
      '**/api/orchestration/sessions/*/usage-limit/continue-on',
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill(
              json({
                success: true,
                data: {
                  stopId: 'usage-limit-stop',
                  profiles: [{ ref: 'work', label: 'Work account' }],
                },
              }),
            )
          : route.fulfill(
              json({
                success: true,
                data: {
                  result: { kind: 'not-switched' },
                  recovery: continueOnRecovery,
                },
              }),
            ),
    );
  }
  if (blockedRecovery)
    await page.route('**/api/orchestration/sessions/*/usage-limit', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            recovery: {
              failureKind: 'rate-limit',
              scope: 'account',
              decision: 'wait-until-reset',
              outcome: 'armed',
              dueAt: '2030-01-01T23:00:00Z',
              attempts: 0,
              maxAttempts: 1,
              usageLimit: true,
              autoResume: true,
              updatedAt: '2026-04-12T00:00:01Z',
              admission: {
                state: 'blocked',
                reason: 'scan-unavailable',
                retryAt: '2030-01-01T21:01:00Z',
              },
            },
          },
        }),
      ),
    );

  await Promise.all([
    page.route('**/api/system/status', (route) =>
      route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          providers: {
            configured: [],
            detected: { ollama: false, bedrock: false },
          },
          capabilities: {
            chat: { ready: true, source: 'codex' },
            runtime: { ready: true, source: 'codex' },
            knowledge: { ready: false, source: null },
            acp: { ready: false, source: null },
          },
          recommendation: null,
          prerequisites: [],
          clis: { claude: false, codex: true, 'kiro-cli': false },
        }),
      ),
    ),
    page.route('**/api/system/capabilities', (route) =>
      route.fulfill(
        json({ voice: { stt: [], tts: [] }, context: { providers: [] } }),
      ),
    ),
    page.route('**/api/models/capabilities', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route('**/api/projects', read([PROJECT])),
    page.route(`**/api/projects/${PROJECT.slug}/layouts`, read([])),
    page.route(
      `**/api/projects/${PROJECT.slug}`,
      read({
        ...PROJECT,
        createdAt: '2026-04-12T00:00:00Z',
        updatedAt: '2026-04-12T00:00:00Z',
      }),
    ),
    page.route('**/api/agents', (route) =>
      route.fulfill(
        json({
          success: true,
          data: textOnly
            ? [{ ...AGENTS[0], name: 'Hypothetical text-only runtime' }]
            : AGENTS,
        }),
      ),
    ),
    page.route('**/api/connections/agents', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            agentConnectionFixture({
              id: 'codex',
              kind: 'agent',
              type: textOnly ? 'acp' : 'codex',
              name: textOnly
                ? 'Hypothetical text-only runtime'
                : 'Codex (remote-host proxy)',
              enabled: true,
              // Only the hypothetical runtime refuses images. Real Codex and
              // Claude Code adapters both declare image-input.
              capabilities: textOnly
                ? ['agent-runtime', 'file-input']
                : ['agent-runtime', 'file-input', 'image-input'],
              config: { defaultModel: 'gpt-6.1-sol' },
              runtimeCatalog: {
                source: 'live',
                builtInModels: [],
                models: [
                  {
                    id: 'gpt-6.1-sol',
                    originalId: 'gpt-6.1-sol',
                    name: LONG_MODEL_NAME,
                  },
                ],
              },
              status: 'ready',
              prerequisites: [],
            }),
          ],
        }),
      ),
    ),
    page.route('**/api/connections/models', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route('**/config/app', (route) =>
      route.fulfill(
        json({
          success: true,
          data: { defaultModel: 'gpt-6.1-sol' },
        }),
      ),
    ),
    page.route('**/api/orchestration/providers', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [{ provider: 'codex', activeSessions: 0, prerequisites: [] }],
        }),
      ),
    ),
    page.route('**/api/orchestration/sessions/read-model', async (route) => {
      await projectionWait;
      return route.fulfill(
        json({
          success: true,
          data: executionRequests.map((request) => ({
            threadId: request.conversationId,
            conversationId: request.conversationId,
            provider: 'codex',
            ...(declaredProfile ? { durability: declaredProfile } : {}),
            model: 'gpt-6.1-sol',
            assignedAgentSlug: 'codex',
            status: stopped ? 'error' : 'running',
            lifecycleState: stopped ? 'failed' : 'running',
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: '2026-04-12T00:00:00Z',
            isLoaded: true,
            isPersisted: true,
            eventCount: stopped ? 2 : 1,
            ...(stopped
              ? {
                  lastEventMethod: 'runtime.error',
                  lastRuntimeErrorUsageLimit: true,
                  lastRuntimeErrorMessage: 'Usage limit reached',
                }
              : {}),
          })),
        }),
      );
    }),
    page.route('**/api/orchestration/chat', async (route) => {
      const request = route.request().postDataJSON() as Record<string, unknown>;
      executionRequests.push(request);
      const conversationId = String(request.conversationId ?? '');
      const turnId = `provider-turn-${executionRequests.length}`;
      await mockRuntimeConversation(page, {
        id: conversationId,
        agentSlug: 'codex',
        title: 'Composer capability task',
        provider: 'codex',
        model: 'gpt-6.1-sol',
        canContinue: true,
        durability: declaredProfile ?? undefined,
        turns: () => [
          [
            {
              eventId: `${turnId}-started`,
              method: 'turn.started',
              provider: 'codex',
              threadId: conversationId,
              turnId,
              createdAt: '2026-04-12T00:00:00Z',
              prompt: request.message,
            },
            ...(stopped
              ? [
                  {
                    eventId: `${turnId}-limit`,
                    method: 'runtime.error',
                    provider: 'codex',
                    threadId: conversationId,
                    turnId,
                    createdAt: '2026-04-12T00:00:01Z',
                    message: 'Usage limit reached',
                    code: 'usageLimitExceeded',
                    retriable: false,
                    details: { usageLimit: true, scope: 'account' },
                  },
                ]
              : []),
          ],
        ],
      });
      await route.fulfill(
        json(
          foregroundMessageReceiptEnvelope({
            conversationId,
            providerTurnId: turnId,
            agent: 'codex',
          }),
        ),
      );
    }),
    // Upload staging, in the shapes the staging client reads (the same
    // composer attachment staging fixture).
    page.route('**/api/orchestration/attachment-staging/capability', (route) =>
      route.fulfill(
        json({ state: 'supported', version: 1, maxConcurrentUploads: 3 }),
      ),
    ),
    page.route('**/api/orchestration/attachment-staging/prepare', (route) => {
      const descriptor = route.request().postDataJSON();
      const stageId = `stage-${prepared.size}`;
      const entry = {
        ...descriptor,
        stageId,
        uploadGrant: 'fixture-upload-grant',
        expiresAt: '2030-01-01T00:00:00Z',
      };
      prepared.set(stageId, entry);
      return route.fulfill(json(entry));
    }),
    page.route(
      /\/api\/orchestration\/attachment-staging\/stage-\d+$/,
      (route) => {
        const entry = prepared.get(
          new URL(route.request().url()).pathname.split('/').at(-1)!,
        );
        if (!entry) throw new Error('Unknown staged file');
        const { uploadGrant: _, ...descriptor } = entry;
        return route.fulfill(
          json({
            ...descriptor,
            source: 'current-composer',
            digest: `sha256-${'a'.repeat(64)}`,
          }),
        );
      },
    ),
    page.route('**/api/orchestration/attachment-staging/reconcile', (route) => {
      const { stageIds } = route.request().postDataJSON();
      return route.fulfill(
        json(
          stageIds.map((id: string) => {
            const entry = prepared.get(id);
            if (!entry) throw Error('Unknown stage');
            const { uploadGrant: _, ...descriptor } = entry;
            return {
              stageId: id,
              state: 'complete',
              reference: {
                ...descriptor,
                source: 'current-composer',
                digest: `sha256-${'a'.repeat(64)}`,
              },
            };
          }),
        ),
      );
    }),
    page.route('**/agents/*/conversations', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route('**/agents/*/conversations/*/messages', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route(
      (url) => url.pathname === '/api/conversations',
      read({ items: [], hasMore: false }),
    ),
    page.route('**/events', (route) => route.abort()),
  ]);
  return prepared;
}

/**
 * The dock's New chat, on a desktop. Maximized: in a dock too short for the
 * composer's rows, an attachment chip already squeezes the draft under the
 * controls row (an existing reservation limit this spec does not cover).
 */
async function openDockStartComposer(page: Page) {
  await page.goto('/?dock=open&maximize=true');
  const add = page
    .locator('#chat-dock')
    .getByRole('button', { name: 'New chat', exact: true })
    .last();
  await expect(add).toBeVisible({ timeout: 15_000 });
  await add.click();
  const modal = page.getByRole('region', { name: 'New chat', exact: true });
  await expect(modal).toBeVisible({ timeout: 10_000 });
  const composer = modal.getByRole('form', { name: 'Start work' });
  await (
    await runSetupControl(composer, (panel) =>
      panel.getByRole('button', { name: /^Agent:/ }),
    )
  ).click();
  const agents = page.getByRole('dialog', { name: 'Choose agent' });
  const runtimeRow = agents.locator('[data-agent-slug="codex"]').first();
  await expect(runtimeRow).toBeVisible({ timeout: 10_000 });
  await runtimeRow.click();
  return { composer, started: () => expect(modal).toBeHidden() };
}

/** Home's start composer, which hands its start to the dock (a phone). */
async function openHomeStartComposer(page: Page) {
  await page.goto('/');
  const composer = page.getByRole('form', { name: 'Start work' });
  await expect(
    await runSetupControl(composer, (panel) =>
      panel.getByRole('button', { name: /^Agent: Codex/ }),
    ),
  ).toBeVisible({ timeout: 15_000 });
  await closeRunSetup(page);
  return {
    composer,
    started: () =>
      expect(
        page.getByRole('group', { name: 'Message composer', exact: true }),
      ).toBeVisible(),
  };
}

const openStartComposer = (page: Page, label: 'desktop' | 'phone') =>
  label === 'desktop'
    ? openDockStartComposer(page)
    : openHomeStartComposer(page);

async function attachmentControl(
  page: Page,
  composer: import('@playwright/test').Locator,
  label: 'desktop' | 'phone',
) {
  if (label === 'desktop')
    return composer.getByRole('button', { name: 'Attach files' });
  await composer
    .getByRole('button', { name: 'Composer actions', exact: true })
    .click();
  return page
    .getByRole('menu', { name: 'Composer actions' })
    .getByRole('menuitem', { name: /^Attach files/ });
}

/** Attach through the native picker in a new or ongoing chat. */
async function attachThroughPicker(
  page: Page,
  button: import('@playwright/test').Locator,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  const chooser = page.waitForEvent('filechooser');
  await button.click();
  await (await chooser).setFiles(file);
}

async function evidence(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({
    path: testInfo.outputPath(name),
    animations: 'disabled',
  });
  const directory = process.env.STATION_COMPOSER_EVIDENCE_DIR;
  if (directory) {
    await mkdir(directory, { recursive: true });
    await copyFile(testInfo.outputPath(name), join(directory, name));
  }
}

for (const [label, width] of [
  ['phone', 390],
  ['desktop', 1440],
] as const) {
  test(`native Codex ${label}: a missing durability profile disables Steer`, async ({
    page,
  }, testInfo) => {
    const executionRequests: Array<Record<string, unknown>> = [];
    await page.setViewportSize({ width, height: 900 });
    await installMockOrchestrationSse(page);
    let releaseProjection!: () => void;
    const projectionWait = new Promise<void>((resolve) => {
      releaseProjection = resolve;
    });
    await seedRoutes(page, executionRequests, false, null, projectionWait);
    const { composer, started } = await openStartComposer(page, label);
    await closeRunSetup(page);
    await composer
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill('start without a profile');
    await composer.getByRole('button', { name: 'Start', exact: true }).click();
    await started();
    await waitForMockOrchestrationSse(page);
    const input = page.getByRole('group', {
      name: 'Message composer',
      exact: true,
    });
    await closeRunSetup(page);
    await input.getByRole('textbox').fill('keep this follow-up');
    try {
      for (const phase of ['pending', 'unavailable'] as const) {
        if (phase === 'unavailable') releaseProjection();
        for (const theme of ['dark', 'light']) {
          await page.setViewportSize({ width, height: 900 });
          await page.evaluate(
            (value) =>
              document.documentElement.setAttribute('data-theme', value),
            theme,
          );
          await page.emulateMedia({
            reducedMotion: theme === 'light' ? 'reduce' : 'no-preference',
          });
          const queue = page.getByRole('button', { name: 'Send mode: Queue' });
          if (phase === 'unavailable') {
            await expect(queue).toHaveAttribute(
              'title',
              'Steering unavailable: the host did not report a durability profile.',
            );
          }
          await queue.click();
          const mode = page.getByRole('dialog', {
            name: 'Send mode',
            exact: true,
          });
          const steer = mode.getByRole('button', {
            name: /Steer (this turn|when safe)/,
          });
          await expect(steer).toBeDisabled();
          if (label === 'phone') {
            await mode.evaluate(async (panel) => {
              await Promise.all(
                panel.getAnimations().map((animation) => animation.finished),
              );
            });
            await expect
              .poll(() =>
                steer.evaluate((button) => {
                  const grip = button
                    .closest('[role=dialog]')
                    ?.parentElement?.querySelector(
                      '.responsive-sheet-handle__grip',
                    );
                  if (!grip) return null;
                  const label = document.createRange();
                  label.selectNodeContents(button);
                  return (
                    label.getBoundingClientRect().top -
                    grip.getBoundingClientRect().bottom
                  );
                }),
              )
              .toBeGreaterThanOrEqual(0);
          }
          await expect(
            mode.getByText(
              phase === 'pending'
                ? 'Loading steering support…'
                : 'Station couldn’t confirm steering support. Queue your message for the next turn.',
            ),
          ).toBeVisible();
          await evidence(
            page,
            testInfo,
            `steering-${phase}-${width}-${theme}.png`,
          );
          await page.keyboard.press('Escape');
          await expect(mode).toBeHidden();
          await expect(input.getByRole('textbox')).toHaveValue(
            'keep this follow-up',
          );
        }
      }
    } finally {
      releaseProjection();
    }
    expect(executionRequests).toHaveLength(1);
  });
}

test('blocked credential recovery explains its reason and retry at both widths and themes', async ({
  page,
}, testInfo) => {
  const executionRequests: Array<Record<string, unknown>> = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMockOrchestrationSse(page);
  await seedRoutes(
    page,
    executionRequests,
    false,
    STEERING_ENGINE_DURABILITY,
    undefined,
    true,
  );
  const { composer, started } = await openStartComposer(page, 'desktop');
  await closeRunSetup(page);
  await composer
    .getByRole('textbox', { name: 'What would you like done?' })
    .fill('start and reach the usage limit');
  await composer.getByRole('button', { name: 'Start', exact: true }).click();
  await started();
  const banner = page.getByTestId('usage-limit-banner');
  await expect(banner).toContainText(
    'saved credential recovery records cannot be read',
  );
  await expect(banner.getByRole('status')).toContainText('Next check');
  await expect(
    banner.getByRole('button', { name: 'Resume now', exact: true }),
  ).toBeEnabled();
  for (const width of [390, 1440])
    for (const theme of ['dark', 'light']) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      await evidence(page, testInfo, `recovery-blocked-${width}-${theme}.png`);
    }
});

for (const [state, recovery] of [
  [
    'reset-known',
    {
      failureKind: 'rate-limit',
      scope: 'account',
      decision: 'wait-until-reset',
      outcome: 'armed',
      dueAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      attempts: 0,
      maxAttempts: 1,
      usageLimit: true,
      autoResume: true,
      updatedAt: '2026-04-12T00:00:01Z',
    },
  ],
  [
    'reset-unknown',
    {
      failureKind: 'rate-limit',
      scope: 'account',
      decision: 'manual',
      outcome: 'manual',
      attempts: 0,
      maxAttempts: 1,
      usageLimit: true,
      updatedAt: '2026-04-12T00:00:01Z',
    },
  ],
] as const) {
  test(`a usage-limit stop (${state}) offers Continue on another account at both widths and themes`, async ({
    page,
  }, testInfo) => {
    const executionRequests: Array<Record<string, unknown>> = [];
    await page.setViewportSize({ width: 1440, height: 900 });
    await installMockOrchestrationSse(page);
    await seedRoutes(
      page,
      executionRequests,
      false,
      STEERING_ENGINE_DURABILITY,
      undefined,
      false,
      recovery,
    );
    const { composer, started } = await openStartComposer(page, 'desktop');
    await closeRunSetup(page);
    await composer
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill('start and reach the usage limit');
    await composer.getByRole('button', { name: 'Start', exact: true }).click();
    await started();
    const banner = page.getByTestId('usage-limit-banner');
    await expect(banner).toContainText('Usage limit reached');
    await expect(
      banner.getByRole('button', { name: 'Resume now', exact: true }),
    ).toBeEnabled();
    if (state === 'reset-unknown') {
      // The free labelled slot carries the other account.
      await expect(
        banner.getByRole('button', { name: 'Continue on Work account' }),
      ).toBeEnabled();
    } else {
      // Both labelled slots are taken; the account is behind the menu.
      await banner
        .getByRole('button', { name: 'More usage limit actions' })
        .click();
      await expect(
        page.getByRole('menuitem', { name: 'Continue on Work account' }),
      ).toBeVisible();
    }
    for (const width of [390, 1440])
      for (const theme of ['dark', 'light']) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        await evidence(
          page,
          testInfo,
          `usage-limit-continue-on-${state}-${width}-${theme}.png`,
        );
      }
  });
}

test('saving a Codex default persists into a fresh Start composer', async ({
  page,
  request,
}, testInfo) => {
  const api = createAuthenticatedE2ERequest(request);
  const path = '/api/me/preferences';
  const readDefault = async () => {
    const response = await api.get(path);
    expect(response.ok()).toBe(true);
    return (
      (await response.json()).data.values.interactiveApprovalModes?.codex ??
      null
    );
  };
  const setDefault = async (codex: string | null) => {
    const response = await api.patch(path, {
      data: { interactiveApprovalModes: { codex } },
    });
    expect(response.ok()).toBe(true);
  };
  const original = await readDefault();
  try {
    await setDefault('auto');
    await page.setViewportSize({ width: 1440, height: 900 });
    await installMockOrchestrationSse(page);
    await seedRoutes(page, []);
    const openPicker = async () => {
      const { composer } = await openStartComposer(page, 'desktop');
      return runSetupControl(composer, (panel) =>
        panel.getByRole('button', { name: /^Permissions: / }),
      );
    };
    const permissions = await openPicker();
    const sheet = page.getByRole('dialog', { name: 'Approval mode' });
    await permissions.click();
    await expect(
      sheet.getByRole('radio', { name: /^Auto My default/ }),
    ).toBeChecked();
    await sheet.getByText('Ask first', { exact: true }).click();
    await expect(sheet).toBeHidden();
    await permissions.click();
    await sheet
      .getByRole('checkbox', { name: 'Save as my Codex default' })
      .check();
    expect(await readDefault()).toBe('auto');
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === path &&
        response.request().method() === 'PATCH' &&
        response.request().postDataJSON().interactiveApprovalModes?.codex ===
          'ask',
    );
    await sheet
      .getByRole('button', { name: 'Save Ask first as my default' })
      .click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    expect(
      (await response.json()).data.values.interactiveApprovalModes.codex,
    ).toBe('ask');
    await expect(
      page.getByText('Ask first saved as your Codex default.', { exact: true }),
    ).toBeVisible();
    expect(await readDefault()).toBe('ask');
    const fresh = await openPicker();
    await fresh.click();
    await expect(sheet.getByText('From your saved default')).toBeVisible();
    await expect(
      sheet.getByRole('radio', { name: /^Ask first My default/ }),
    ).toBeChecked();
    await evidence(page, testInfo, 'saved-codex-default.png');
    await sheet
      .getByRole('checkbox', { name: 'Save next choice as my Codex default' })
      .check();
    await sheet
      .locator('label')
      .filter({ has: page.getByRole('radio', { name: /^Default / }) })
      .click();
    await expect(
      page.getByText('Cleared your Codex default.', { exact: true }),
    ).toBeVisible();
    expect(await readDefault()).toBeNull();
  } finally {
    await setDefault(original);
    expect(await readDefault()).toBe(original);
  }
});

for (const [label, viewport] of [
  ['desktop', { width: 1280, height: 860 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`${label}: a file attached at Start reaches the new chat's first send`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const executionRequests: Array<Record<string, unknown>> = [];
    await installMockOrchestrationSse(page);
    const prepared = await seedRoutes(page, executionRequests);
    const { composer, started } = await openStartComposer(page, label);

    await closeRunSetup(page);
    await composer
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill('read these notes');
    await attachThroughPicker(
      page,
      await attachmentControl(page, composer, label),
      NOTES,
    );
    const files = composer.getByRole('list', { name: 'Files for this chat' });
    await expect(files.getByRole('listitem')).toHaveText(['notes.txt']);
    await expect(
      composer.getByRole('button', { name: 'Remove notes.txt' }),
    ).toBeVisible();
    await evidence(page, testInfo, `start-composer-file-${label}.png`);

    await composer.getByRole('button', { name: 'Start', exact: true }).click();
    await started();
    await waitForMockOrchestrationSse(page);
    await expect
      .poll(() => executionRequests.length, { timeout: 15_000 })
      .toBe(1);
    expect(prepared.size).toBe(1);
    expect(executionRequests[0]).toMatchObject({
      message: 'read these notes',
      attachmentRefs: [
        { stageId: 'stage-0', name: NOTES.name, source: 'current-composer' },
      ],
    });
    await evidence(page, testInfo, `start-composer-sent-${label}.png`);
  });

  test(`${label}: full access picked at Start rides the new chat's first send`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(
      label === 'desktop' ? { width: 1440, height: 900 } : viewport,
    );
    const executionRequests: Array<Record<string, unknown>> = [];
    await installMockOrchestrationSse(page);
    await seedRoutes(page, executionRequests);
    const { composer, started } = await openStartComposer(page, label);

    await (
      await runSetupControl(composer, (panel) =>
        panel.getByRole('button', { name: /^Permissions: / }),
      )
    ).click();
    const sheet = page.getByRole('dialog', { name: 'Approval mode' });
    await expect(sheet).toBeVisible();
    await evidence(
      page,
      testInfo,
      `start-composer-approval-sheet-${label}.png`,
    );
    // A person taps the option's row (its label); choosing full access
    // swaps the list for its confirmation.
    await sheet
      .locator('label')
      .filter({
        has: page.getByRole('radio', { name: /^Full access Caution/ }),
      })
      .click();
    const confirm = page.getByRole('alertdialog', {
      name: 'Turn on full access?',
    });
    await expect(confirm).toBeVisible();
    expect(executionRequests).toHaveLength(0);
    await confirm.getByRole('button', { name: 'Enable full access' }).click();
    await expect(confirm).toBeHidden();
    await expect(sheet).toBeHidden();
    await expect(
      await runSetupControl(composer, (panel) =>
        panel.getByRole('button', {
          name: /^Permissions: Full access\. Chosen for this chat/,
        }),
      ),
    ).toBeVisible();
    await evidence(page, testInfo, `start-composer-approval-${label}.png`);

    await closeRunSetup(page);
    await composer
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill('go');
    await composer.getByRole('button', { name: 'Start', exact: true }).click();
    await started();
    await waitForMockOrchestrationSse(page);
    await expect
      .poll(() => executionRequests.length, { timeout: 15_000 })
      .toBe(1);
    expect(executionRequests[0]).toMatchObject({
      message: 'go',
      setApprovalMode: 'never',
      setApprovalModeBasedOn: null,
    });
  });

  test(`${label}: dictation setup opens, holds focus and closes by keyboard`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      Object.defineProperty(window, 'SpeechRecognition', { value: undefined });
      Object.defineProperty(window, 'webkitSpeechRecognition', {
        value: undefined,
      });
    });
    const executionRequests: Array<Record<string, unknown>> = [];
    await installMockOrchestrationSse(page);
    await seedRoutes(page, executionRequests);
    const { composer } = await openStartComposer(page, label);
    const mic = composer.getByRole('button', { name: 'Set up dictation' });
    // Focusing Home's resting composer reveals its tools.
    await composer
      .getByRole('textbox', { name: 'What would you like done?' })
      .focus();
    await expect(mic).toBeVisible();
    let reached = false;
    for (let tabs = 0; tabs < 15 && !reached; tabs += 1) {
      await page.keyboard.press('Tab');
      reached = await mic.evaluate((el) => el === document.activeElement);
    }
    expect(reached, 'Tab reaches Set up dictation').toBe(true);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Set up dictation' });
    await expect
      .poll(() =>
        dialog.evaluate((panel) => panel.contains(document.activeElement)),
      )
      .toBe(true);
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(mic).toBeFocused();
  });
  test(`${label}: typing keeps Stop in place`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const executionRequests: Array<Record<string, unknown>> = [];
    await installMockOrchestrationSse(page);
    await seedRoutes(page, executionRequests);
    const { composer, started } = await openStartComposer(page, label);
    await closeRunSetup(page);
    await composer
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill('start the task');
    await composer.getByRole('button', { name: 'Start', exact: true }).click();
    await started();
    await waitForMockOrchestrationSse(page);
    await expect
      .poll(() => executionRequests.length, { timeout: 15_000 })
      .toBe(1);

    const messageComposer = page.getByRole('group', {
      name: 'Message composer',
      exact: true,
    });
    const textarea = messageComposer.getByRole('textbox');
    await expect(textarea).toHaveAttribute('placeholder', 'Type a message…');
    const stop = page.getByRole('button', { name: 'Stop the current turn' });
    await expect(stop).toBeVisible();
    await evidence(page, testInfo, `running-turn-empty-${label}.png`);
    if (label === 'phone') {
      // An empty phone draft has nothing to queue: Stop holds the bar's
      // trailing slot and no Queue/Steer control shows (#6559).
      const bar = page.locator('.chat-input__capsule');
      await expect(
        bar.getByRole('button', { name: 'Stop the current turn' }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Queue for next turn', exact: true }),
      ).toHaveCount(0);
      // Typing moves Stop into the whisper strip above the bar, beside the
      // Queue pill, and Send takes the bar's trailing slot.
      await textarea.fill('a follow-up');
      const whisper = page.locator('.chat-input__whisper-controls');
      await expect(
        whisper.getByRole('button', { name: 'Stop the current turn' }),
      ).toBeVisible();
      await expect(
        whisper.getByRole('button', {
          name: 'Send mode: Queue',
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        bar.getByRole('button', { name: 'Queue for next turn', exact: true }),
      ).toBeVisible();
      const barBox = (await bar.boundingBox())!;
      for (const control of [
        whisper.getByRole('button', { name: 'Stop the current turn' }),
        whisper.getByRole('button', {
          name: 'Send mode: Queue',
          exact: true,
        }),
      ]) {
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.y + box.height).toBeLessThanOrEqual(barBox.y + 1);
      }
      await evidence(page, testInfo, `${label}-stop-after-typing.png`);
      return;
    }

    const before = (await stop.boundingBox())!;
    await textarea.fill('a follow-up');
    await expect(
      page.getByRole('button', {
        name: 'Queue for next turn',
        exact: true,
      }),
    ).toBeVisible();
    const after = (await stop.boundingBox())!;
    const geometry = await page.locator('.chat-controls-row').evaluate((row) =>
      [...row.children].map((el) => ({
        className: el.className,
        x: el.getBoundingClientRect().x,
        width: el.getBoundingClientRect().width,
        flex: getComputedStyle(el).flex,
        minWidth: getComputedStyle(el).minWidth,
      })),
    );
    expect(after.x, JSON.stringify(geometry)).toBeCloseTo(before.x, 0);
    await evidence(page, testInfo, `${label}-stop-after-typing.png`);
  });

  test(`${label}: a running turn keeps attach usable and says why files wait`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const executionRequests: Array<Record<string, unknown>> = [];
    await installMockOrchestrationSse(page);
    await seedRoutes(page, executionRequests);
    // This host can stage the files, but cannot hold them in the busy queue.
    const response = await page.request.get('/.well-known/station/v1');
    expect(response.ok()).toBe(true);
    const handshake = (await response.json()) as {
      capabilities: Record<string, unknown>;
    };
    delete handshake.capabilities.followUpAttachments;
    await page.route('**/.well-known/station/v1', (route) =>
      route.fulfill({ json: handshake }),
    );
    const { composer, started } = await openStartComposer(page, label);
    await closeRunSetup(page);
    await composer
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill('start the task');
    await composer.getByRole('button', { name: 'Start', exact: true }).click();
    await started();
    await waitForMockOrchestrationSse(page);
    await expect
      .poll(() => executionRequests.length, { timeout: 15_000 })
      .toBe(1);

    const messageComposer = page.getByRole('group', {
      name: 'Message composer',
      exact: true,
    });
    const textarea = messageComposer.getByRole('textbox');
    await expect(textarea).toHaveAttribute('placeholder', 'Type a message…');
    const conversationId = executionRequests[0].conversationId;
    await emitMockOrchestrationEvent(page, 'orchestration:snapshot', {
      sessions: [
        {
          provider: 'codex',
          threadId: conversationId,
          conversationId,
          model: 'gpt-6.1-sol',
          status: 'running',
          durability: STEERING_ENGINE_DURABILITY,
        },
      ],
    });
    const stop = page.getByRole('button', { name: 'Stop the current turn' });
    await expect(stop).toBeVisible();
    await evidence(page, testInfo, `running-turn-empty-${label}.png`);

    const chip = page.getByRole('button', { name: /^Agent & model:/ });
    for (const name of [AGENTS[0].name, LONG_MODEL_NAME]) {
      await expect(chip).toHaveAccessibleName(
        new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      );
    }
    const modelName = chip.locator('.agent-model-trigger__model');
    await expect(modelName).toHaveText(LONG_MODEL_NAME);
    expect(
      await modelName.evaluate(
        (element) => getComputedStyle(element).textOverflow,
      ),
    ).toBe('ellipsis');
    for (const control of [chip, stop]) {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    }

    const stopBefore = (await stop.boundingBox())!;
    if (label === 'phone') {
      // An empty phone draft keeps Stop in the bar's trailing slot (#6559).
      await expect(
        page.locator('.chat-input__capsule').getByRole('button', {
          name: 'Stop the current turn',
          exact: true,
        }),
      ).toBeVisible();
      expect(
        stopBefore.height,
        'Stop remains a phone touch target',
      ).toBeGreaterThanOrEqual(44);
    }
    await closeRunSetup(page);
    await textarea.fill('a follow-up');
    await expect(
      page.getByRole('button', {
        name: 'Queue for next turn',
        exact: true,
      }),
    ).toBeVisible();
    if (label === 'phone') {
      // Typing moves Stop into the whisper strip, above the bar.
      await expect(
        page.locator('.chat-input__whisper-controls').getByRole('button', {
          name: 'Stop the current turn',
          exact: true,
        }),
      ).toBeVisible();
    } else {
      const stopAfter = await stop.boundingBox();
      expect(stopAfter!.x).toBeCloseTo(stopBefore!.x, 0);
    }
    await expect(
      page.getByRole('button', { name: 'Send mode: Queue' }),
    ).toBeVisible();
    await evidence(page, testInfo, `running-turn-queue-${label}.png`);
    await page
      .getByRole('button', { name: 'Send mode: Queue', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Send mode: Steer' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(
      page.getByRole('button', {
        name: 'Steer current turn',
        exact: true,
      }),
    ).toBeEnabled();
    await evidence(page, testInfo, `running-turn-steer-${label}.png`);
    if (label === 'desktop') {
      const originalTheme = await page
        .locator('html')
        .getAttribute('data-theme');
      try {
        for (const width of [390, 1440]) {
          for (const theme of ['dark', 'light']) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate((value) => {
              document.documentElement.setAttribute('data-theme', value);
            }, theme);
            await expect(page.locator('html')).toHaveAttribute(
              'data-theme',
              theme,
            );
            await expect(
              page.getByRole('button', { name: 'Send mode: Steer' }),
            ).toBeVisible();
            await expect(stop).toBeVisible();
            await evidence(
              page,
              testInfo,
              `native-steering-${width}-${theme}.png`,
            );
          }
        }
      } finally {
        await page.setViewportSize(viewport);
        await page.evaluate((value) => {
          if (value === null)
            document.documentElement.removeAttribute('data-theme');
          else document.documentElement.setAttribute('data-theme', value);
        }, originalTheme);
      }
    }
    // Horizontally: at 390px a running turn's full row (Clear, Send, Queue,
    // Stop) wraps onto a second line, which is a separate, existing limit.
    await closeRunSetup(page);
    await textarea.fill('');

    // Attach is not disabled by the running turn; a file joins the draft and
    // the composer says why it waits, with the way out beside it.
    const attach = await attachmentControl(
      page,
      page.locator('.chat-input__capsule'),
      label,
    );
    await expect(attach).toBeEnabled();
    await attachThroughPicker(page, attach, NOTES);
    const reason = messageComposer.getByText(
      'Files can’t be added to a running turn',
      { exact: false },
    );
    await expect(reason).toBeVisible();
    await closeRunSetup(page);
    await textarea.fill('with a file');
    await expect(
      page.getByRole('button', {
        name: 'Queue for next turn',
        exact: true,
      }),
    ).toBeDisabled();
    await closeRunSetup(page);
    await textarea.press('Enter');
    await evidence(page, testInfo, `running-turn-file-${label}.png`);
    expect(executionRequests).toHaveLength(1);
    await messageComposer
      .getByRole('button', { name: 'Remove attachments' })
      .click();
    await expect(reason).toBeHidden();
  });
}

test("a pasted image the new chat's engine cannot see keeps the message for the person", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const executionRequests: Array<Record<string, unknown>> = [];
  await installMockOrchestrationSse(page);
  const prepared = await seedRoutes(page, executionRequests, true);
  const { composer, started } = await openDockStartComposer(page);
  await closeRunSetup(page);
  await composer
    .getByRole('textbox', { name: 'What would you like done?' })
    .fill('look at this screenshot');
  // Clipboard payload seam: proves intake once a browser delivers file data,
  // not Android keyboard/IME delivery into a native WebView.
  await composer.getByRole('textbox').evaluate(
    (field, bytes) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(
        new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' }),
      );
      field.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, clipboardData }),
      );
    },
    [...SHOT.buffer],
  );
  await expect(
    composer.getByRole('list', { name: 'Files for this chat' }),
  ).toContainText('shot.png');
  await composer.getByRole('button', { name: 'Start', exact: true }).click();
  await started();
  const messageComposer = page.getByRole('group', {
    name: 'Message composer',
    exact: true,
  });
  // The chat's own intake answers for its engine, and the first send waits
  // for the person instead of going out without the file.
  await expect(messageComposer.getByText('cannot see images')).toBeVisible();
  // The reply trigger names the chat's Agent (#6559).
  await expect(
    page
      .locator('.chat-input .chat-controls-row')
      .getByRole('button', { name: /^Agent & model:/ }),
  ).toHaveAccessibleName(/Hypothetical text-only runtime/);
  await expect(messageComposer.getByRole('textbox')).toHaveValue(
    'look at this screenshot',
  );
  await evidence(page, testInfo, 'start-composer-image-refused-desktop.png');
  expect(prepared.size).toBe(0);
  expect(executionRequests).toHaveLength(0);
});

test.describe('on a touch phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('the start composer field shows one focus ring and no resize grip', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      Object.defineProperty(window, 'SpeechRecognition', { value: undefined });
      Object.defineProperty(window, 'webkitSpeechRecognition', {
        value: undefined,
      });
    });
    const executionRequests: Array<Record<string, unknown>> = [];
    await installMockOrchestrationSse(page);
    await seedRoutes(page, executionRequests);
    const { composer } = await openHomeStartComposer(page);
    const field = composer.getByRole('textbox', {
      name: 'What would you like done?',
    });
    await field.tap();
    // With nobody chosen to hear them, the microphone opens setup.
    const mic = composer.getByRole('button', { name: 'Set up dictation' });
    await expect(mic).not.toHaveAttribute('aria-disabled', 'true');
    const micBox = await mic.boundingBox();
    expect(micBox).toBeTruthy();
    await page.touchscreen.tap(
      micBox!.x + micBox!.width / 2,
      micBox!.y + micBox!.height / 2,
    );
    const setup = page.getByRole('dialog', { name: 'Set up dictation' });
    await expect(setup.getByRole('button', { name: 'Record' })).toBeDisabled();
    await setup.evaluate((panel) =>
      Promise.all(panel.getAnimations().map((animation) => animation.finished)),
    );
    const setupBox = await setup.boundingBox();
    expect(setupBox).toBeTruthy();
    expect(setupBox!.x).toBeGreaterThanOrEqual(0);
    expect(setupBox!.y).toBeGreaterThanOrEqual(0);
    expect(setupBox!.x + setupBox!.width).toBeLessThanOrEqual(390);
    expect(setupBox!.y + setupBox!.height).toBeLessThanOrEqual(844);
    await evidence(page, testInfo, 'touch-dictation-setup-phone.png');
    await page.keyboard.press('Escape');
    await field.tap();
    await closeRunSetup(page);
    await field.fill('Fix the flaky upload test');
    const style = await field.evaluate((element) => {
      const computed = getComputedStyle(element);
      return {
        focused: document.activeElement === element,
        outline: computed.outlineStyle,
        resize: computed.resize,
      };
    });
    // The box's own focus border is the ring; the field draws none inside it.
    expect(style).toEqual({ focused: true, outline: 'none', resize: 'none' });
    await evidence(page, testInfo, 'touch-start-composer-focus-phone.png');
  });
});
