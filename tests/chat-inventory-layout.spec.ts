import type { Server } from 'node:http';
import {
  ensureChatDockOpen,
  waitForAgentRemoved,
  waitForDispatchThroughCapacityRetries,
  waitForSeededAgent,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  expect,
  test,
} from './helpers/authenticated-request';
import { monitorBrowserHealth } from './helpers/browser-health';
import {
  desktopChatDetailsTrigger,
  openChatDetailsInputs,
  phoneChatDetailsControls,
} from './helpers/chat-inventory';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';
import { dragDockTo } from './helpers/region-placement';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';

/** The Details sheet preserves the transcript width and keyboard focus (#3882). */
const CONNECTION_ID = 'e2e-chat-inventory-layout-fixture';
const MODEL = 'station-chat-inventory-layout:latest';
const REPLY = 'Chat inventory layout fixture answered the composer.';
/** TRANSCRIPT_MIN_WIDTH (src-ui/src/components/chat/transcriptMeasure.ts). */
const TRANSCRIPT_FLOOR = 640;

interface LlmConnection {
  id: string;
  enabled?: boolean;
  capabilities?: string[];
}

async function enabledLlmConnections(request: AuthenticatedE2ERequest) {
  const response = await request.get('/api/connections/models');
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { data?: LlmConnection[] };
  return (body.data ?? []).filter(
    (connection) =>
      connection.enabled !== false &&
      (connection.capabilities ?? []).includes('llm'),
  );
}

async function setConnectionsEnabled(
  request: AuthenticatedE2ERequest,
  connections: LlmConnection[],
  enabled: boolean,
) {
  for (const connection of connections) {
    const response = await request.put(
      `/api/connections/${encodeURIComponent(connection.id)}`,
      { data: { ...connection, enabled } },
    );
    expect(response.ok()).toBe(true);
  }
}

test.describe('Chat Details and transcript layout (#3882)', () => {
  let fixtureServer: Server | null = null;
  let suspended: LlmConnection[] = [];
  let seededAgentSlug = '';

  test.afterEach(async ({ authenticatedRequest }) => {
    const removedSlug = seededAgentSlug;
    try {
      if (removedSlug) {
        const removal = await authenticatedRequest.delete(
          `/agents/${encodeURIComponent(removedSlug)}`,
        );
        expect(removal.ok() || removal.status() === 404).toBe(true);
      }
      const connectionRemoval = await authenticatedRequest.delete(
        `/api/connections/${CONNECTION_ID}`,
      );
      expect(connectionRemoval.ok() || connectionRemoval.status() === 404).toBe(
        true,
      );
      await setConnectionsEnabled(
        authenticatedRequest,
        suspended.splice(0),
        true,
      );
      if (removedSlug)
        await waitForAgentRemoved(authenticatedRequest, removedSlug);
    } finally {
      seededAgentSlug = '';
      await closeFixtureServer(fixtureServer);
      fixtureServer = null;
    }
  });

  test('keeps the transcript at its floor with no gutter at 1440 and 1600px', async ({
    page,
    authenticatedRequest,
    baseURL,
  }, testInfo) => {
    test.setTimeout(240_000);
    if (!baseURL) throw new Error('Playwright baseURL is required');
    const browserHealth = await monitorBrowserHealth(page);

    suspended = await enabledLlmConnections(authenticatedRequest);
    await setConnectionsEnabled(authenticatedRequest, suspended, false);
    const chatRequests: unknown[] = [];
    const fixture = await startOllamaFixture(
      MODEL,
      (body) => chatRequests.push(body),
      REPLY,
    );
    fixtureServer = fixture.server;
    const connectionCreated = await authenticatedRequest.post(
      '/api/connections',
      {
        data: {
          id: CONNECTION_ID,
          kind: 'model',
          type: 'ollama',
          name: 'Chat inventory layout fixture',
          enabled: true,
          capabilities: ['llm'],
          config: { baseUrl: fixture.origin, defaultModel: MODEL },
          status: 'ready',
          prerequisites: [],
        },
      },
    );
    expect(connectionCreated.ok()).toBe(true);
    const agentSlug = `e2e-chat-inventory-layout-${Date.now()}`;
    const agentCreated = await authenticatedRequest.post('/agents', {
      data: {
        slug: agentSlug,
        name: `E2E Chat Inventory Layout ${Date.now()}`,
        prompt: 'Answer in one short sentence.',
      },
    });
    expect(agentCreated.ok()).toBe(true);
    seededAgentSlug = agentSlug;
    await waitForSeededAgent(authenticatedRequest, agentSlug);

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(baseURL);
    const draft = page.getByRole('form', { name: 'Start work' });
    await (
      await runSetupControl(draft, (panel) =>
        panel.getByRole('button', { name: /^Agent:/ }),
      )
    ).click({ timeout: 30_000 });
    await page
      .getByRole('dialog', { name: 'Choose agent' })
      .locator(`.new-chat-modal__agent[data-agent-slug="${agentSlug}"]`)
      .click({ timeout: 30_000 });
    await closeRunSetup(page);
    await draft
      .getByRole('textbox', { name: 'What would you like done?', exact: true })
      .fill('Chat inventory layout.');
    await draft.getByRole('button', { name: 'Start', exact: true }).click();
    await ensureChatDockOpen(page);
    await waitForDispatchThroughCapacityRetries(page, chatRequests, 1);
    const dock = page.locator('#chat-dock');
    await expect(dock.getByText(REPLY, { exact: true })).toBeVisible({
      timeout: 30_000,
    });

    // Closed with its Close button at 1600px and with Escape at 1440px.
    for (const [width, closeWith] of [
      [1600, 'Close'],
      [1440, 'Escape'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      const trigger = desktopChatDetailsTrigger(page);
      const transcript = dock.locator('.chat-messages');
      await expect(transcript).toBeVisible();
      const before = await transcript.boundingBox();
      expect(before?.width ?? 0).toBeGreaterThanOrEqual(TRANSCRIPT_FLOOR - 0.5);
      await trigger.focus();
      await page.keyboard.press('Enter');
      const sheet = page.getByRole('dialog', { name: 'Details', exact: true });
      await expect(sheet).toBeVisible();
      const close = sheet.getByRole('button', { name: 'Close details' });
      // The shared dialog surface moves focus onto its panel when it opens.
      await expect(sheet).toBeFocused();
      const during = await transcript.boundingBox();
      expect(during?.width).toBeCloseTo(before?.width ?? 0, 0);
      if (closeWith === 'Close') await close.press('Enter');
      else await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(trigger).toBeFocused();
    }
    // #3951: the same real chat in a 400px side dock must remain usable.
    await page.setViewportSize({ width: 1600, height: 900 });
    await dragDockTo(page, 'right');
    await expect(dock).toHaveClass(/chat-dock--right/);
    const resize = dock.getByRole('button', {
      name: 'Resize chat dock',
      exact: true,
    });
    const handle = await resize.boundingBox();
    const beforeResize = await dock.boundingBox();
    if (!handle || !beforeResize)
      throw new Error('Side dock resize handle is missing');
    await page.mouse.move(
      handle.x + handle.width / 2,
      handle.y + handle.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      beforeResize.x + beforeResize.width - 400,
      handle.y + handle.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await expect
      .poll(async () => Math.round((await dock.boundingBox())?.width ?? 0))
      .toBe(400);
    const sideDetails = desktopChatDetailsTrigger(page);
    await sideDetails.click();
    const sideSheet = page.getByRole('dialog', {
      name: 'Details',
      exact: true,
    });
    await expect(sideSheet).toBeVisible();
    await expect(
      sideSheet.getByRole('button', { name: 'Close details' }),
    ).toBeInViewport();
    await sideSheet.getByRole('button', { name: 'Close details' }).click();
    await expect(dock.getByText(REPLY, { exact: true })).toBeVisible();
    await expect(sideDetails).toBeFocused();
    for (const width of [1600, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const phone = phoneChatDetailsControls(page);
      const trigger =
        width === 390 ? phone.chatActions : desktopChatDetailsTrigger(page);
      await trigger.click();
      if (width === 390) await phone.detailsRow.click();
      const reader = await openChatDetailsInputs(page);
      await expect(reader).toBeVisible();
      await reader
        .getByRole('button', {
          name: 'Authored message View details',
          exact: true,
        })
        .click();
      await expect(
        reader.getByText('Chat inventory layout.', { exact: true }),
      ).toBeVisible();
      await expect(
        reader.getByRole('button', { name: 'Open session', exact: true }),
      ).toBeVisible();
      await reader.screenshot({
        path: testInfo.outputPath(`inventory-details-${width}.png`),
      });
      await reader
        .getByRole('button', {
          name: 'Authored message Hide details',
          exact: true,
        })
        .click();
      await reader
        .getByRole('button', { name: 'Close details', exact: true })
        .click();
      await expect(trigger).toBeFocused();
    }
    await page.setViewportSize({ width: 1600, height: 900 });
    await desktopChatDetailsTrigger(page).click();
    const reopenedReader = await openChatDetailsInputs(page);
    await reopenedReader
      .getByRole('button', {
        name: 'Authored message View details',
        exact: true,
      })
      .click();
    const openedConversation = dock.getByRole('region', {
      name: 'Conversation',
      exact: true,
    });
    const openedTranscript =
      openedConversation.getByTestId('session-transcript');
    await expect(openedConversation).toHaveCount(0);
    await reopenedReader
      .getByRole('button', { name: 'Open session', exact: true })
      .click();
    await expect(reopenedReader).toBeHidden();
    await expect(openedConversation).toBeVisible();
    await expect(
      openedConversation.getByRole('heading', {
        name: 'Chat inventory layout.',
        exact: true,
      }),
    ).toBeVisible();
    await expect(openedTranscript).toBeVisible();
    await expect(
      openedTranscript.getByText('Chat inventory layout.', { exact: true }),
    ).toBeVisible();
    await expect(
      openedTranscript.getByText(REPLY, { exact: true }),
    ).toBeVisible();
    browserHealth.assertHealthy();
  });
});
