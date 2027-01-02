import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { errors, expect, type Locator, type Page } from '@playwright/test';
import {
  type AuthenticatedE2ERequest,
  test as authenticatedTest,
} from './authenticated-request';
import { closeFixtureServer, startOllamaFixture } from './ollama-fixture';

/**
 * Shared seeding and locators for the redone Agents surfaces
 * (`reports/agents-lane/DESIGN.md` §2 the readiness board, §3 the editor,
 * §4 New agent, §5 the New Chat picker).
 *
 * Every seed goes through the LIVE Station API rather than `page.route`: the
 * whole point of these journeys is that the row state, the fixing verb and the
 * Create gate are the SERVER's answers rendered verbatim (DESIGN P4). A mocked
 * `unavailableReason` would prove the renderer and nothing about the
 * derivation, so the specs that consume this helper are all classified
 * `shared-instance-exclusive` in `tests/e2e-manifest.mjs`.
 */

export interface SeededAgent {
  slug: string;
  name: string;
}

interface AgentSeedInput {
  slug: string;
  name: string;
  prompt?: string;
  description?: string;
  execution?: Record<string, unknown>;
}

/**
 * `POST /agents` (the management route) — note the bare path: the enriched
 * read surface is `/api/agents`, but creation and update are mounted on
 * `/agents` (`src-server/runtime/routes/runtime-routes.ts`).
 */
export async function seedAgent(
  request: AuthenticatedE2ERequest,
  input: AgentSeedInput,
): Promise<SeededAgent> {
  const response = await request.post('/agents', {
    data: {
      slug: input.slug,
      name: input.name,
      prompt: input.prompt ?? 'You are a seeded end-to-end fixture.',
      ...(input.description ? { description: input.description } : {}),
      ...(input.execution ? { execution: input.execution } : {}),
    },
  });
  expect(
    response.ok(),
    `seeding agent ${input.slug} failed with HTTP ${response.status()}`,
  ).toBe(true);
  return { slug: input.slug, name: input.name };
}

export async function seedAgentEditorProvider(
  request: AuthenticatedE2ERequest,
) {
  const modelConnectionId = 'agents-editor-fixture';
  const fixture = await startOllamaFixture('fixture-model:latest');
  const close = async () => {
    try {
      await request.delete(`/api/connections/${modelConnectionId}`);
    } finally {
      await closeFixtureServer(fixture.server);
    }
  };
  try {
    const response = await request.post('/api/connections', {
      data: {
        id: modelConnectionId,
        kind: 'model',
        type: 'ollama',
        name: 'Fixture provider',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: fixture.origin },
        status: 'ready',
        prerequisites: [],
      },
    });
    expect(
      response.ok(),
      `seeding the agent editor provider returned ${response.status()}`,
    ).toBe(true);
    await expect
      .poll(
        async () => {
          const inventory = await request.get('/api/connections/models');
          const { data } = (await inventory.json()) as {
            data: Array<{ id: string; status: string }>;
          };
          return data.find((row) => row.id === modelConnectionId)?.status;
        },
        { timeout: 20_000 },
      )
      .toBe('ready');
    return { modelConnectionId, modelId: fixture.model, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function deleteAgent(
  request: AuthenticatedE2ERequest,
  slug: string,
): Promise<void> {
  await request.delete(`/agents/${encodeURIComponent(slug)}`);
}

export interface AgentReadRecord {
  name?: string;
  description?: string;
  prompt?: string;
  execution?: {
    agentConnectionId?: string;
    modelConnectionId?: string;
    credentialProfileRef?: string;
  };
}

export async function readAgent(
  request: AuthenticatedE2ERequest,
  slug: string,
): Promise<AgentReadRecord> {
  const response = await request.get(`/api/agents/${encodeURIComponent(slug)}`);
  expect(
    response.ok(),
    `reading agent ${slug} failed with HTTP ${response.status()}`,
  ).toBe(true);
  const body = (await response.json()) as { data?: AgentReadRecord };
  expect(body.data, `agent ${slug} was not returned`).toBeTruthy();
  return body.data as AgentReadRecord;
}

export interface CatalogAgent {
  slug: string;
  name: string;
  available?: boolean;
  unavailableReason?: string;
  unavailableFix?: { kind?: string; target?: string };
  enable?: unknown;
}

/** `GET /api/agents` — the enriched catalog the Agents rail actually renders. */
export async function readAgentCatalog(
  request: AuthenticatedE2ERequest,
): Promise<CatalogAgent[]> {
  const response = await request.get('/api/agents');
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { data?: CatalogAgent[] };
  return body.data ?? [];
}

/**
 * `GET /api/agents` WITH the envelope's own staleness flag.
 *
 * The route serves `lastStableCatalog` — a snapshot captured BEFORE this
 * seed — whenever the runtime's agent-configuration revision is still moving
 * (`src-server/routes/agents/enriched-agents.ts`, "Agent catalog unstable
 * after retries; serving the last stable catalog"), and marks it
 * `catalogState: 'reconciling'`. `fetchAgentsEnriched` drops that flag
 * (`packages/sdk/src/client/agents.ts`), so the rail renders the snapshot with
 * nothing saying so. A spec that seeds through the API and then opens the page
 * has to read the flag itself.
 */
export async function readAgentCatalogEnvelope(
  request: AuthenticatedE2ERequest,
): Promise<{ agents: CatalogAgent[]; reconciling: boolean }> {
  const response = await request.get('/api/agents');
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    data?: CatalogAgent[];
    catalogState?: string;
  };
  return {
    agents: body.data ?? [],
    reconciling: body.catalogState === 'reconciling',
  };
}

/** Block until the SERVER reports `slug` on a read it calls stable. */
export async function waitForSeededAgent(
  request: AuthenticatedE2ERequest,
  slug: string,
  timeout = 30_000,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const { agents, reconciling } = await readAgentCatalogEnvelope(request);
        return !reconciling && agents.some((agent) => agent.slug === slug);
      },
      {
        timeout,
        message: `/api/agents never reported ${slug} on a stable read; the rail can only render what that read returns`,
      },
    )
    .toBe(true);
}

/** The mirror image, for teardown: the delete is visible on a stable read. */
export async function waitForAgentRemoved(
  request: AuthenticatedE2ERequest,
  slug: string,
  timeout = 30_000,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const { agents, reconciling } = await readAgentCatalogEnvelope(request);
        return !reconciling && !agents.some((agent) => agent.slug === slug);
      },
      {
        timeout,
        message: `/api/agents still reports ${slug} after its delete; the next spec would inherit it`,
      },
    )
    .toBe(true);
}

export interface AgentConnectionRecord {
  id: string;
  name: string;
  setup?: { state?: string };
  enabled?: boolean;
}

/**
 * The engine connections the SERVER reports, so a CLI journey names a real
 * installed CLI instead of guessing one. The caller asserts at least one is
 * ready — an environment with no engine is a failure of the run, never a
 * reason for the spec to pass quietly.
 */
export async function readyAgentConnections(
  request: AuthenticatedE2ERequest,
): Promise<AgentConnectionRecord[]> {
  const response = await request.get('/api/connections/agents');
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { data?: AgentConnectionRecord[] };
  return (body.data ?? []).filter(
    (connection) =>
      connection.enabled !== false && connection.setup?.state === 'ready',
  );
}

const acpFixtureRoot = new URL(
  '../../src-server/providers/__tests__/fixtures/',
  import.meta.url,
);

/** Register a process through Station so readiness comes from its real ACP handshake. */
export const testWithReadyEngine = authenticatedTest.extend<{
  readyEngine: AgentConnectionRecord;
  readyEngineArguments: string[];
}>({
  readyEngineArguments: [[], { option: true }],
  readyEngine: [
    async ({ authenticatedRequest, readyEngineArguments }, use) => {
      const suffix = randomUUID();
      const id = `e2e-agent-engine-${suffix}`;
      const name = `E2E fixture engine ${suffix.slice(0, 8)}`;
      try {
        const created = await authenticatedRequest.post('/acp/connections', {
          data: {
            id,
            name,
            command: process.execPath,
            args: [
              fileURLToPath(new URL('fake-acp-agent.mjs', acpFixtureRoot)),
              '--engine-profile',
              fileURLToPath(
                new URL('acp-engine-profiles/kiro.json', acpFixtureRoot),
              ),
              ...readyEngineArguments,
            ],
          },
        });
        expect(
          created.status(),
          'fixture engine registered through Station',
        ).toBe(200);
        await expect
          .poll(
            async () =>
              (await readyAgentConnections(authenticatedRequest)).find(
                (engine) => engine.id === id,
              )?.name,
            { timeout: 20_000 },
          )
          .toBe(name);
        await use({ id, name });
      } finally {
        const removed = await authenticatedRequest.delete(
          `/acp/connections/${id}`,
        );
        expect([200, 404], 'fixture engine released').toContain(
          removed.status(),
        );
        const agent = await authenticatedRequest.delete(`/agents/${id}`);
        expect([202, 404], 'fixture engine Agent released').toContain(
          agent.status(),
        );
        await waitForAgentRemoved(authenticatedRequest, id);
      }
    },
    { timeout: 60_000 },
  ],
});

/** The rail row for `name`, as one `.split-pane__item-row` (row + trailing). */
export function agentRow(page: Page, name: string): Locator {
  return page
    .locator('.agents-list .page-row')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
}

/** The row's ONE server-derived state word (`AgentReadinessCell` part="status"). */
export function agentRowStatus(page: Page, name: string): Locator {
  return agentRow(page, name).locator('.status-pill');
}

/** The row's trailing action cell: Chat when Ready, otherwise the one repair. */
export function agentRowAction(page: Page, name: string): Locator {
  return agentRow(page, name).locator('.page-row__control button');
}

/**
 * Wait for the rail to have rendered rows. `SplitPaneLayout` paints a skeleton
 * while `useAgentsQuery` is in flight, and every assertion below reads row
 * content, so a spec that starts asserting too early measures the skeleton.
 */
export async function waitForAgentsRail(page: Page): Promise<void> {
  await expect(page.locator('.agents-list .page-row').first()).toBeVisible({
    timeout: 20_000,
  });
}

export async function openAgentCreationEngine(page: Page, engineId: string) {
  const dialog = page.getByRole('dialog', { name: 'New agent' });
  await dialog
    .getByRole('button', { name: 'Change' })
    .click({ timeout: 20_000 });
  await dialog.getByLabel('Engine', { exact: true }).selectOption(engineId);
}

export function createButton(page: Page): Locator {
  return page
    .getByRole('dialog', { name: 'New agent' })
    .getByRole('button', { name: 'Create', exact: true });
}

/**
 * Open a chat with `agentName` the way the product does: the editor's Chat
 * action opens the New Chat picker (DESIGN §5), and the agent's row in it
 * starts the conversation.
 */
/** Open the desktop region or mobile dock without matching the inbox toggle. */
export async function ensureChatDockOpen(page: Page): Promise<void> {
  const expand = page.getByRole('button', {
    name: /^(?:Expand chat(?: dock)?|Full screen chat|Show Chat|Show Chats(?:,? \d+ needs? you)?(?:,? \d+ working)?(?:,? \d+ unread)?)$/,
  });
  const openControl = page
    .getByRole('button', {
      name: /^(?:Collapse chat(?: dock)?|Hide Chat|Restore chat size)$/,
    })
    .filter({ visible: true })
    .first();
  // One button whose name flips with the dock's state. The product can open
  // the dock itself (a chat start) after `expand` resolves and before the
  // click lands; the click then hits "Hide Chat" and closes it (#4175). So the
  // state is read again after every click instead of from one look.
  await expect(async () => {
    if (!(await openControl.isVisible()) && (await expand.isVisible())) {
      try {
        await expand.click({ timeout: 2_000 });
      } catch (error) {
        // The product can open the dock while this locator waits to act.
        if (!(error instanceof errors.TimeoutError)) throw error;
      }
    }
    await expect(openControl).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
}

/**
 * Waits for `targetCount` requests, retrying through Station's own "Host is
 * at capacity" refusal (a real, disclosed shared-host condition, not a
 * defect in the journey using this): the product's own composer keeps a
 * `Retry` control alongside that banner rather than auto-retrying, so this
 * clicks it exactly like a real user would, bounded by an overall deadline
 * rather than looping forever.
 */
export async function waitForDispatchThroughCapacityRetries(
  page: Page,
  requests: unknown[],
  targetCount: number,
  overallTimeoutMs = 120_000,
): Promise<void> {
  const deadline = Date.now() + overallTimeoutMs;
  const retryButton = page.getByRole('button', { name: 'Retry' });
  let lastRetryFailure: unknown;
  while (Date.now() < deadline) {
    if (requests.length >= targetCount) return;
    const remaining = Math.max(1_000, deadline - Date.now());
    const pollTimeout = Math.min(10_000, remaining);
    try {
      await expect
        .poll(() => requests.length, { timeout: pollTimeout })
        .toBeGreaterThanOrEqual(targetCount);
      return;
    } catch {
      // `.first()` makes a strict-mode violation impossible here, so the
      // removed `.catch(() => false)` could only ever have hidden a closed
      // page — which is not a reason to report "no Retry".
      if (await retryButton.first().isVisible()) {
        try {
          await retryButton.first().click();
        } catch (error) {
          // The click failure is KEPT rather than discarded. Swallowing it and
          // `continue`-ing spent every remaining iteration pretending a click
          // had happened, and then ended on a sentence asserting there was no
          // visible Retry — which this branch has just established is false.
          // A present-but-unclickable Retry (covered by an overlay, detached
          // between the check and the click) is a different fault from a host
          // at capacity, and the reader was being told it was the latter.
          lastRetryFailure = error;
        }
        continue;
      }
      if (Date.now() >= deadline)
        throw new Error(
          `dispatch never reached ${targetCount} request(s) (host at capacity with no visible Retry, or a genuine failure) within ${overallTimeoutMs}ms`,
        );
    }
  }
  expect(
    requests.length,
    'final dispatch count after retrying through capacity refusals' +
      (lastRetryFailure === undefined
        ? ''
        : `. A visible Retry was found but could not be clicked, which is NOT ` +
          `a host-at-capacity refusal: ${String(lastRetryFailure)}`),
  ).toBeGreaterThanOrEqual(targetCount);
}

/** Press Chat on an open Agent. It is a page header action, not in the editor. */
export async function pressAgentChat(page: Page): Promise<void> {
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Chat', exact: true })
    .click();
}

export async function openChatWithAgent(
  page: Page,
  agentName: string,
): Promise<void> {
  await pressAgentChat(page);
  const picker = page.getByRole('dialog');
  await expect(picker).toBeVisible({ timeout: 15_000 });
  await picker.getByRole('button', { name: new RegExp(agentName) }).click();
  await expect(page.getByPlaceholder(/^Write a message/)).toBeVisible({
    timeout: 20_000,
  });
}

/** Send `text` through the real composer and wait for the assistant's reply. */
export async function sendComposerTurn(
  page: Page,
  text: string,
  expected: RegExp,
  timeout = 90_000,
): Promise<void> {
  const composer = page.getByPlaceholder(/^Write a message/);
  await composer.fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    page
      .locator(
        '#chat-dock .message.assistant, #chat-workspace-pane .message.assistant',
      )
      .filter({ hasText: expected })
      .last(),
  ).toBeVisible({ timeout });
}
