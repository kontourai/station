import { agentId } from '@kontourai/station-contracts/agent-identity';
import type {
  AdoptedSessionResult,
  OrchestrationSessionSummary,
} from '@kontourai/station-contracts/orchestration';
import type {
  ProjectSharedTaskHistory,
  ProjectSharedTaskSummary,
} from '@kontourai/station-contracts/project-shared-task';
import type { ProjectTaskRoomBrowserHistory } from '@kontourai/station-contracts/project-task-room-browser';
import { isSessionLifecycleStateAtRest } from '@kontourai/station-contracts/session-lifecycle';
import { surfaceDeepLink } from '@kontourai/station-contracts/surface-deep-link';
import { expect, type Page } from '@playwright/test';
import {
  buildLongSessionTurns,
  createLongSessionEventWindowHandler,
} from './fixtures/long-session';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import { rejectUnexpectedFixtureRequest } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import {
  addDirectReceiver,
  captureConnectionState,
  ensureConnectionInboxOpen,
  expectChatStation,
  startConnectionChat,
  stationJson,
  test,
} from './helpers/peer-chat-stations';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';

/** The line on a message whose send got no answer. */
const noAnswerYet = (page: Page) =>
  page.locator('.chat-messages .message-delivery__label').filter({
    hasText: /^No answer yet\. Resends only if it never arrived\.$/,
  });

test.use({ hostModel: true });
test.setTimeout(600_000);

test('host and peer dock adopt the same writable conversation controls', async ({
  page,
  stations,
}, testInfo) => {
  test.setTimeout(600_000);
  const { streams } = stations;
  await startConnectionChat(page, 'host', 'Check the local project.');
  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  await expect.poll(() => streams.length).toBe(1);
  expect(streams[0]!.station).toBe('source');
  streams[0]!.stream.text('Local text arrives while the provider is running.');
  await expect(transcript).toContainText(
    'Local text arrives while the provider is running.',
  );
  await captureConnectionState(page, testInfo, 'host-streaming');
  expect(streams[0]!.offeredTools).toContain(
    'stationDocs_listStationDocsTopics',
  );
  streams[0]!.stream.tool(
    'stationDocs_listStationDocsTopics',
    {},
    'host-topics',
  );
  streams[0]!.stream.finish('tool_calls');
  await expect(
    transcript.getByRole('button', { name: 'Allow once', exact: true }),
  ).toBeEnabled();
  await captureConnectionState(page, testInfo, 'host-approval');
  await page.getByRole('button', { name: 'Allow once', exact: true }).click();
  await expect.poll(() => streams.length).toBe(2);
  streams[1]!.stream.text('Local approval completed.');
  streams[1]!.stream.finish();
  await expect(transcript).toContainText('Local approval completed.');
  await expect(page.getByPlaceholder(/^Write a message/)).toBeEditable();
  await captureConnectionState(page, testInfo, 'host-idle');
  const localDraft = 'Keep the local draft while receiver events arrive.';
  await page.getByPlaceholder(/^Write a message/).fill(localDraft);
  await startConnectionChat(
    page,
    'relay',
    'Use the receiver with the same composer.',
  );
  await expect.poll(() => streams.length).toBe(3);
  expect(streams[2]!.station).toBe('receiver');
  streams[2]!.stream.text('Receiver uses the shared conversation body.');
  streams[2]!.stream.finish();
  await expect(transcript).toContainText(
    'Receiver uses the shared conversation body.',
  );
  await expect(page.getByPlaceholder(/^Write a message/)).toBeEditable();
  await expectChatStation(page, 'Receiver');
  const paired = await addDirectReceiver(page, stations.receiver);
  const composer = page.getByPlaceholder(/^Write a message/);
  const stillRelayed = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname.includes(
        '/chat-api/api/orchestration/chat',
      ),
  );
  await composer.fill('Keep the existing relay principal.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await stillRelayed;
  await expect.poll(() => streams.length).toBe(4);
  streams[3]!.stream.text('Existing chat stayed on its relay.');
  streams[3]!.stream.finish();
  await expect(transcript).toContainText('Existing chat stayed on its relay.');
  const directRequest = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      request.url() === `${stations.receiver.api}/api/orchestration/chat`,
  );
  await startConnectionChat(
    page,
    'relay',
    'Prefer the independently paired direct route.',
  );
  const direct = await directRequest;
  // Reduce credential comparison to a boolean so assertion output cannot disclose it.
  expect(
    (await direct.headerValue('authorization')) ===
      `Bearer ${paired.credential}`,
  ).toBe(true);
  await expect.poll(() => streams.length).toBe(5);
  streams[4]!.stream.text('The new chat uses the direct receiver Device.');
  await expect(transcript).toContainText(
    'The new chat uses the direct receiver Device.',
  );
  await expectChatStation(page, 'Direct Receiver');
  await captureConnectionState(page, testInfo, 'direct-streaming');
  streams[4]!.stream.finish();
  await expect(composer).toBeEditable();
  await captureConnectionState(page, testInfo, 'direct-idle');
  const inbox = await ensureConnectionInboxOpen(page);
  await inbox
    .getByRole('button', { name: /^Check the local project\.(?:\s|$)/ })
    .click();
  await expect(transcript).toContainText('Local approval completed.');
  await expect(transcript).not.toContainText(
    'The new chat uses the direct receiver Device.',
  );
  await expect(composer).toHaveValue(localDraft);
  await page.evaluate(() => {
    window.stationConnectionFaults.holdEventReconnects();
    window.stationConnectionFaults.disconnectObservation(true);
    window.stationConnectionFaults.holdDeliveryLookups();
  });
  await page.evaluate(() => window.stationConnectionFaults.loseNextSend());
  await composer.fill('Check this local lost acknowledgement.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => streams.length).toBe(6);
  // Station looks by itself, so the message says that and offers no Check.
  await expect(noAnswerYet(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Check/ })).toHaveCount(0);
  await expect(
    transcript.getByText('Check this local lost acknowledgement.', {
      exact: true,
    }),
  ).toHaveCount(1);
  await captureConnectionState(page, testInfo, 'host-uncertain');
  streams[5]!.stream.text('The local uncertain turn ran once.');
  streams[5]!.stream.finish();
  await page.evaluate(() =>
    window.stationConnectionFaults.releaseDeliveryLookups(),
  );
  await expect(noAnswerYet(page)).toHaveCount(0);
  await page.evaluate(() => {
    window.stationConnectionFaults.disconnectObservation(false);
    window.stationConnectionFaults.releaseEventReconnects();
  });
  await expect(transcript).toContainText('The local uncertain turn ran once.');
  await stationJson(
    stations.source,
    `/api/pairing/devices/${encodeURIComponent(stations.sourceDeviceId)}/scope`,
    'POST',
    { scope: ['orchestration:read'] },
  );
  await composer.fill('Keep this local refused message editable.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(transcript).toContainText("didn't accept this message.");
  await expect(composer).toBeEditable();
  await expect(composer).toHaveValue(
    'Keep this local refused message editable.',
  );
  await expect(transcript).not.toContainText('could not confirm');
  await expect(
    page.getByText('insufficient_scope', { exact: true }),
  ).not.toBeVisible();
  await captureConnectionState(page, testInfo, 'host-refused');
  expect(streams).toHaveLength(6);
});

test.describe('delivery recovery in the dock', () => {
  test.use({ hasTouch: true });

  test('keyboard and touch can check an unanswered send without losing the next draft', async ({
    page,
    stations,
  }) => {
    const { streams } = stations;
    await startConnectionChat(
      page,
      'host',
      'Open a conversation for a follow-up.',
    );
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await expect.poll(() => streams.length).toBe(1);
    streams[0]!.stream.text('Ready for the follow-up.');
    streams[0]!.stream.finish();
    await expect(transcript).toContainText('Ready for the follow-up.');
    const composer = page.getByPlaceholder(/^Write a message/);
    await expect(composer).toBeEditable();

    // Station accepts the send. Withhold the acknowledgement, live events and
    // history, then fail the delivery lookup while the next draft is open.
    const delivery = /\/turn-deliveries\/[^/?]+(?:\?|$)/;
    await page.route(delivery, (route) =>
      route.request().method() === 'GET'
        ? route.abort()
        : rejectUnexpectedFixtureRequest(route),
    );
    await page.evaluate(() => {
      window.stationConnectionFaults.holdEventReconnects();
      window.stationConnectionFaults.disconnectObservation(true);
      window.stationConnectionFaults.loseNextSend();
    });
    const sent = 'Only send this follow-up once.';
    const draft = 'Keep this next draft unsent.';
    await composer.fill(sent);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => streams.length).toBe(2);
    streams[1]!.stream.text('The follow-up ran once.');
    streams[1]!.stream.finish();
    const trigger = page.getByRole('button', {
      name: 'Waiting · 1',
      exact: true,
    });
    const queue = page.getByRole('dialog', {
      name: 'Waiting messages',
      exact: true,
    });
    // Station looks by itself: no Check, and nothing it finds moves the draft.
    const check = queue.getByRole('button', { name: /^Check/ });
    const more = queue.getByRole('button', { name: 'More delivery actions' });
    await expect(trigger).toBeVisible();
    await composer.fill(draft);
    await trigger.press('Enter');
    await expect(queue).toContainText(sent);
    await expect(check).toHaveCount(0);
    await more.press('Enter');
    await expect(
      page.getByRole('menuitem', { name: 'Discard…' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(queue).toBeHidden();
    await expect(composer).toHaveValue(draft);

    await page.setViewportSize({ width: 390, height: 900 });
    await trigger.tap();
    await expect(queue).toContainText(sent);
    await expect(more).toBeInViewport({ ratio: 1 });
    await expect(check).toHaveCount(0);
    await queue.getByRole('button', { name: 'Close waiting messages' }).tap();
    await expect(composer).toHaveValue(draft);
    await expect(trigger).toBeVisible();

    await page.unroute(delivery);
    await page.evaluate(() => {
      window.stationConnectionFaults.disconnectObservation(false);
      window.stationConnectionFaults.releaseEventReconnects();
    });
    await expect(transcript).toContainText('The follow-up ran once.');
    await expect(trigger).toHaveCount(0);
    await expect(transcript.getByText(sent, { exact: true })).toHaveCount(1);
    await expect(composer).toHaveValue(draft);
    expect(streams).toHaveLength(2);
  });
});

test('a legacy Activity link opens the Session in Chat with a writable composer and immediate Stop', async ({
  page,
  stations,
}) => {
  const { sessionId } = await startConnectionChat(
    page,
    'host',
    'Read this conversation from a saved link.',
  );
  await expect.poll(() => stations.streams.length).toBe(1);
  stations.streams[0]!.stream.text('The original reply is still here.');
  stations.streams[0]!.stream.finish();
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('The original reply is still here.');
  await expect
    .poll(
      async () => {
        const { data } = await stationJson<{
          data: OrchestrationSessionSummary[];
        }>(stations.source, '/api/orchestration/sessions/read-model');
        const lifecycle = data.find(
          (session) => session.threadId === sessionId,
        )?.lifecycleState;
        return (
          lifecycle !== undefined && isSessionLifecycleStateAtRest(lifecycle)
        );
      },
      { timeout: 45_000 },
    )
    .toBe(true);
  await page.goto(
    new URL(
      `/activity?session=${encodeURIComponent(sessionId)}`,
      stations.source.ui,
    ).href,
  );
  const detail = page.getByTestId('session-detail');
  await expect(
    detail.locator('[data-conversation-density="record"]'),
  ).toBeVisible();
  await expect(
    detail.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('The original reply is still here.');
  const composer = detail.getByRole('textbox', {
    name: 'Message',
    exact: true,
  });
  await expect(composer).toBeEditable();
  await composer.fill('Continue from the Session reader.');
  await detail.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => stations.streams.length).toBe(2);
  stations.streams[1]!.stream.text(
    'This reply started from the Session reader.',
  );
  await expect(detail.getByRole('log')).toContainText(
    'This reply started from the Session reader.',
  );
  const interrupted = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/orchestration/commands' &&
      request.postDataJSON().type === 'interruptTurn',
  );
  await detail.getByRole('button', { name: 'Stop the current turn' }).click();
  expect((await interrupted).postDataJSON().threadId).toBe(sessionId);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('attached record fixture retries opening and sends the draft once to the owned child', async ({
  page,
  stations,
}) => {
  // Typed domain fixtures qualify the parent UI handoff, not provider adoption/authentication.
  const sourceId = 'external:claude:shared-record-fixture';
  const childId = 'shared-record-owned-child';
  const source: OrchestrationSessionSummary = {
    threadId: sourceId,
    provider: 'claude',
    controlMode: 'read-only-attached',
    status: 'ready',
    lifecycleState: 'idle',
    hasActiveTurn: false,
    answerability: { answerable: true },
    attachedSource: {
      kind: 'claude-transcript',
      externalSessionId: 'shared-record-fixture',
      affinity: { kind: 'fixture-home', ref: 'shared-record-home' },
    },
    isLoaded: true,
    isPersisted: true,
    eventCount: 2,
    createdAt: '2026-11-04T00:00:00Z',
    updatedAt: '2026-11-04T00:00:01Z',
  };
  const child: OrchestrationSessionSummary = {
    ...source,
    threadId: childId,
    conversationId: childId,
    provider: 'station-agent',
    controlMode: 'station-owned',
    attachedSource: undefined,
    assignedAgentSlug: agentId('connection-qualification'),
    answerability: { answerable: true },
  };
  const adoption: AdoptedSessionResult = {
    threadId: childId,
    provider: child.provider,
    controlMode: 'station-owned',
    status: 'ready',
    createdAt: child.createdAt,
    updatedAt: child.updatedAt,
  };
  const draft = 'Continue this exact draft.';
  const sends: Array<{
    conversationId: string;
    message: string;
    clientTurnId: string;
  }> = [];
  const commands: string[] = [];
  await installMockOrchestrationSse(page);
  await page.route(
    '**/api/orchestration/sessions/read-model',
    async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      await route.fulfill({
        json: {
          success: true,
          data: commands.length ? [source, child] : [source],
        },
      });
    },
  );
  for (const session of [source, child]) {
    const encoded = encodeURIComponent(session.threadId);
    await page.route(`**/api/orchestration/sessions/${encoded}`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: { success: true, data: { session, events: [] } },
          })
        : rejectUnexpectedFixtureRequest(route),
    );
    await page.route(
      `**/api/orchestration/sessions/${encoded}/event-window**`,
      createLongSessionEventWindowHandler({
        threadId: session.threadId,
        provider: session.provider,
        availableTurns: () =>
          buildLongSessionTurns({
            threadId: session.threadId,
            provider: session.provider,
            turnCount: 1,
            promptText: () => 'Read the original conversation.',
            replyText: () => 'The original transcript stays available.',
          }),
      }),
    );
  }
  await mockRuntimeConversation(page, {
    id: childId,
    agentSlug: 'connection-qualification',
    title: 'Owned continuation',
    provider: 'station-agent',
    model: 'station-connection-qualification:latest',
    canContinue: true,
    turns: () =>
      buildLongSessionTurns({
        threadId: childId,
        provider: 'station-agent',
        turnCount: sends.length,
        promptText: (index) => sends[index]!.message,
        replyText: () => 'The owned child is open.',
      }),
  });
  await page.route('**/api/starter-work/continue-session', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            success: true,
            data: {
              state: 'bound',
              binding: {
                schemaVersion: 1,
                starterId: 'continue-session',
                targetRef: { kind: 'session', id: sourceId },
                operationId: 'starter-session:shared-record',
                boundAt: source.createdAt,
              },
            },
          },
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/api/orchestration/commands', async (route) => {
    if (route.request().method() !== 'POST')
      return rejectUnexpectedFixtureRequest(route);
    const command: { type: string; sourceThreadId?: string } = route
      .request()
      .postDataJSON();
    commands.push(command.type);
    if (command.type !== 'adoptSession' || command.sourceThreadId !== sourceId)
      return rejectUnexpectedFixtureRequest(route);
    await route.fulfill({
      status: 201,
      json: { success: true, data: adoption },
    });
  });
  // The child exists, but opening it fails once. Retry must reuse the adoption.
  await page.route(
    `**/api/conversations/${childId}/open`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 503,
            json: {
              success: false,
              error: 'Conversation temporarily unavailable',
            },
          })
        : rejectUnexpectedFixtureRequest(route),
    { times: 1 },
  );
  await page.route('**/api/orchestration/chat', async (route) => {
    if (route.request().method() !== 'POST')
      return rejectUnexpectedFixtureRequest(route);
    const { conversationId, message, clientTurnId } = route
      .request()
      .postDataJSON();
    sends.push({ conversationId, message, clientTurnId });
    await route.fulfill({
      json: foregroundMessageReceiptEnvelope({
        conversationId: childId,
        agent: child.assignedAgentSlug,
        providerTurnId: 'turn-0',
      }),
    });
  });
  await page.goto(
    new URL(
      surfaceDeepLink({ surfaceId: 'chat', sessionId: sourceId }),
      stations.source.ui,
    ).href,
  );
  const detail = page.getByTestId('session-detail');
  await expect(
    detail.locator('[data-conversation-density="record"]'),
  ).toBeVisible();
  await expect(detail.getByRole('log')).toContainText(
    'The original transcript stays available.',
  );
  await expect(
    detail.getByRole('button', { name: 'Stop the current turn' }),
  ).toHaveCount(0);
  await detail
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill(draft);
  expect(commands).toEqual([]);
  // Only the explicit Continue action may adopt the Session.
  await page
    .getByRole('button', { name: 'Continue in Station', exact: true })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const retry = page.getByRole('button', { name: 'Retry opening' });
  await expect(retry).toBeEnabled();
  await expect(detail.getByRole('log')).toContainText(
    'The original transcript stays available.',
  );
  expect(commands).toEqual(['adoptSession']);
  expect(sends).toEqual([]);
  await retry.press('Enter');
  await expect(detail).toHaveCount(0);
  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  await expect(transcript.getByText(draft, { exact: true })).toBeVisible();
  await expect
    .poll(() => sends)
    .toEqual([
      {
        conversationId: childId,
        message: draft,
        clientTurnId: expect.stringMatching(/\S/),
      },
    ]);
  expect(commands).toEqual(['adoptSession']);
});

// Consumer fixtures prove shared rendering and paging. The real guest access
// boundary remains in project-guest-shared-task-live.spec.ts (smoke-live).
for (const access of ['owner', 'member', 'guest'] as const) {
  test(
    access + ' history keeps admitted records through a failed page and Retry',
    async ({ page, stations }, testInfo) => {
      const created = await stationJson<{ data: { id: string; slug: string } }>(
        stations.source,
        '/api/projects',
        'POST',
        { name: 'History ' + access, slug: 'history-' + access },
      );
      const project = created.data;
      const task = (
        await stationJson<{ data: { id: string; createdAt: string } }>(
          stations.source,
          '/api/tasks',
          'POST',
          { projectId: project.slug, title: 'Shared connection history' },
        )
      ).data;
      const summary: ProjectSharedTaskSummary = {
        version: 'station.shared-project-task/v1',
        project: {
          stationId: 'history-station',
          localProjectId: project.id,
          localProjectSlug: project.slug,
          portableProjectId: 'portable-history',
        },
        task: {
          id: task.id,
          createdAt: task.createdAt,
          title: 'Shared connection history',
          status: 'in_progress',
        },
        shareId: '11111111-1111-4111-8111-111111111111',
        sharedAt: '2026-11-05T00:00:00Z',
      };
      const checkpoint = {
        throughSeq: 2,
        checkpointDigest: 'b'.repeat(64),
        retainedAnchorSeq: 0,
        retainedAnchorDigest: 'c'.repeat(64),
      };
      const first: ProjectSharedTaskHistory & { kind: 'available' } = {
        kind: 'available',
        records: [
          {
            sequence: 1,
            actor: { kind: 'human', label: 'Editor' },
            body: { kind: 'human-message', text: 'A **published decision**' },
            integrity: 'L0',
            digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
          },
        ],
        checkpoint,
        hasMore: true,
        nextCursor: 'fixed-history-two',
      };
      const second: ProjectSharedTaskHistory & { kind: 'available' } = {
        ...first,
        records: [
          {
            ...first.records[0]!,
            sequence: 2,
            body: {
              kind: 'human-message',
              text: 'The next published decision',
            },
          },
        ],
        hasMore: false,
        nextCursor: undefined,
      };
      const list = page.getByRole('list', {
        name:
          access === 'owner' ? 'Task room history' : 'Shared history records',
      });
      let pageAttempts = 0;
      let refreshReads: (string | null)[] | undefined;
      type HistoryFixture = Window & {
        taskRoomEvents?: ReadableStreamDefaultController<Uint8Array>;
      };
      const historyPath =
        access === 'owner'
          ? '/api/tasks/' + encodeURIComponent(task.id) + '/room/history'
          : '/api/projects/' +
            project.slug +
            '/shared-work/' +
            encodeURIComponent(task.id) +
            '/history';
      await page.route('**' + historyPath + '**', async (route) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        const cursor = new URL(route.request().url()).searchParams.get(
          'cursor',
        );
        if (refreshReads) {
          refreshReads.push(cursor);
          await expect(list).toContainText('A published decision');
          await expect(list).toContainText('The next published decision');
        }
        if (cursor) {
          expect(cursor).toBe('fixed-history-two');
          if (++pageAttempts === 1)
            return route.fulfill({
              status: 503,
              json: {
                success: false,
                error: 'private_history_machine_code',
              },
            });
        }
        const data = cursor ? second : first;
        const ownerPage: ProjectTaskRoomBrowserHistory = {
          ...data,
          integrity: 'L0',
        };
        return route.fulfill({
          json: { success: true, data: access === 'owner' ? ownerPage : data },
        });
      });
      if (access === 'owner') {
        // Control the room stream separately from paging. A real presence
        // announcement can refresh both pages as soon as Retry succeeds.
        await page.addInitScript(
          (eventsPath) => {
            const original = window.fetch.bind(window);
            window.fetch = async (input, init) => {
              const url = input instanceof Request ? input.url : String(input);
              if (new URL(url, location.href).pathname !== eventsPath)
                return original(input, init);
              return new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    (window as HistoryFixture).taskRoomEvents = controller;
                  },
                }),
                { headers: { 'Content-Type': 'text/event-stream' } },
              );
            };
          },
          '/api/tasks/' + encodeURIComponent(task.id) + '/room/events',
        );
        await stationJson(
          stations.source,
          '/api/tasks/' + encodeURIComponent(task.id) + '/room',
        );
        await page.goto(
          stations.source.ui + '/tasks/' + encodeURIComponent(task.id),
        );
        await page.getByRole('tab', { name: 'Chat', exact: true }).click();
      } else {
        const memberProject = {
          version: 'station.member-project/v1',
          kind: 'member-project',
          id: project.id,
          slug: project.slug,
          name: 'Shared history Project',
          actions: ['view'],
        };
        await page.route('**/api/projects/' + project.slug, (route) =>
          route.request().method() === 'GET'
            ? route.fulfill({ json: { success: true, data: memberProject } })
            : rejectUnexpectedFixtureRequest(route),
        );
        await page.route(
          '**/api/projects/' + project.slug + '/shared-work',
          (route) =>
            route.request().method() === 'GET'
              ? route.fulfill({ json: { success: true, data: [summary] } })
              : rejectUnexpectedFixtureRequest(route),
        );
        await page.route(
          '**/api/projects/' +
            project.slug +
            '/shared-work/' +
            encodeURIComponent(task.id) +
            '/publication',
          (route) =>
            route.fulfill({
              json: {
                success: true,
                data: { kind: 'shared', publication: summary },
              },
            }),
        );
        const documentPath =
          '/api/projects/' +
          project.slug +
          '/shared-work/' +
          encodeURIComponent(task.id) +
          '/document';
        const documentRoute =
          access === 'guest'
            ? (url: URL) =>
                url.pathname === documentPath &&
                url.searchParams.get('share') === summary.shareId
            : '**' + documentPath;
        await page.route(documentRoute, (route) =>
          route.request().method() === 'GET'
            ? route.fulfill({
                json: { success: true, data: { kind: 'unavailable' } },
              })
            : rejectUnexpectedFixtureRequest(route),
        );
        if (access === 'guest') {
          const guestId = `human:deployment:${'a'.repeat(64)}`;
          // The guest entry must not retain the owner's Device cookie.
          await page.context().clearCookies();
          await page.route('**/api/account-auth', (route) =>
            route.fulfill({
              json: {
                version: 'station.authentication/v1',
                issuer: 'station:test',
                displayName: 'Shared Station',
                sessionCookies: ['account_session'],
                endpoints: [],
              },
            }),
          );
          await page.route('**/api/account-auth/session', (route) =>
            route.fulfill({
              json: {
                data: {
                  principal: {
                    id: guestId,
                    kind: 'human',
                    display: 'Guest',
                  },
                  issuer: 'station:test',
                  expiresAt: '2099-01-01T00:00:00Z',
                  contacts: [],
                },
              },
            }),
          );
          await page.route('**/api/tool-library/access', (route) =>
            route.request().method() === 'GET'
              ? route.fulfill({
                  json: {
                    success: true,
                    principalId: guestId,
                    data: {
                      principalId: guestId,
                      name: 'Guest',
                      station: {
                        name: 'Shared Station',
                        operator: false,
                        canInstallTools: false,
                      },
                      projects: [
                        {
                          id: project.id,
                          slug: project.slug,
                          name: memberProject.name,
                          role: 'viewer',
                          canManageAgents: false,
                          canManageTools: false,
                          canExecute: false,
                        },
                      ],
                    },
                  },
                })
              : rejectUnexpectedFixtureRequest(route),
          );
          await page.route(
            `**/api/tasks/${encodeURIComponent(task.id)}/room`,
            (route) =>
              route.request().method() === 'GET'
                ? route.fulfill({
                    json: { success: true, data: { kind: 'denied' } },
                  })
                : rejectUnexpectedFixtureRequest(route),
          );
          await page.route(
            `**/api/projects/${project.slug}/access`,
            rejectUnexpectedFixtureRequest,
          );
          await page.route('**/api/projects', (route) =>
            route.request().method() === 'GET'
              ? route.fulfill({
                  json: { success: true, data: [memberProject] },
                })
              : rejectUnexpectedFixtureRequest(route),
          );
          await page.goto(`${stations.source.ui}/account`);
          await page
            .getByRole('button', { name: memberProject.name, exact: true })
            .click();
          await page
            .locator('summary')
            .filter({ hasText: 'My access' })
            .click();
          await expect(
            page.getByRole('region', { name: 'My access' }),
          ).toContainText('Viewer');
          await page
            .getByRole('button', { name: summary.task.title, exact: true })
            .click();
          await expect(
            page.getByRole('region', { name: 'My access' }),
          ).toHaveCount(0);
          await page.getByRole('tab', { name: 'Chat', exact: true }).click();
          await expect(
            page.getByText(/This browser’s approval changed/),
          ).toHaveCount(0);
        } else {
          await page.goto(
            stations.source.ui + '/projects/' + project.slug + '?section=tasks',
          );
          await page
            .getByRole('button', {
              name: 'Read shared item: Shared connection history',
            })
            .click();
        }
      }
      await expect(
        list.getByText('published decision', { exact: true }),
      ).toBeVisible();
      if (access !== 'owner')
        await page.getByRole('button', { name: 'Load more messages' }).click();
      await expect(
        page.getByRole('button', { name: 'Retry', exact: true }),
      ).toBeVisible();
      await expect(list).toContainText('A published decision');
      await expect(
        page.getByText('private_history_machine_code', { exact: true }),
      ).toHaveCount(0);
      await expect(list.locator('pre')).toHaveCount(0);
      expect(pageAttempts).toBe(1);
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(list).toContainText('The next published decision');
      await expect(list).toContainText('A published decision');
      expect(pageAttempts).toBe(2);
      if (access === 'owner') {
        await page.waitForFunction(() => 'taskRoomEvents' in window);
        refreshReads = [];
        const refreshed = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname === historyPath &&
            url.searchParams.get('cursor') === first.nextCursor
          );
        });
        await page.evaluate(
          (event) => {
            const stream = (window as HistoryFixture).taskRoomEvents;
            if (!stream) throw new Error('Expected an open Task room stream');
            stream.enqueue(
              new TextEncoder().encode(
                `event: room\ndata: ${JSON.stringify(event)}\n\n`,
              ),
            );
          },
          { type: 'history', ...second, integrity: 'L0' },
        );
        const response = await refreshed;
        expect(response.status()).toBe(200);
        expect(await response.finished()).toBeNull();
        expect(refreshReads).toEqual([null, first.nextCursor]);
        refreshReads = undefined;
        await expect(list).toContainText('A published decision');
        await expect(list).toContainText('The next published decision');
      }
      await captureConnectionState(
        page,
        testInfo,
        access + '-paged-history',
        'history',
      );
      if (access === 'member') {
        await page.route(
          '**/api/projects/' +
            project.slug +
            '/shared-work/' +
            encodeURIComponent(task.id) +
            '/publication',
          (route) =>
            route.fulfill({
              json: {
                success: true,
                data: {
                  kind: 'unshared',
                  project: summary.project,
                  task: summary.task,
                },
              },
            }),
        );
        await page
          .getByRole('button', { name: 'Refresh publication status' })
          .click();
        await expect(list).toHaveCount(0);
        await expect(
          page.getByText('A published decision', { exact: true }),
        ).toHaveCount(0);
      }
    },
  );
}

for (const layout of ['desktop', 'mobile'] as const) {
  test(
    layout +
      ' chat search and keyboard selection retain the latest reader after a stale response',
    async ({ page, stations }, testInfo) => {
      await page.setViewportSize({
        width: layout === 'mobile' ? 390 : 1440,
        height: 900,
      });
      await startConnectionChat(
        page,
        'host',
        'Keep the current chat available.',
      );
      await expect.poll(() => stations.streams.length).toBe(1);
      stations.streams[0]!.stream.text('Current chat is ready.');
      stations.streams[0]!.stream.finish();
      await expect(
        page.getByRole('log', { name: 'Conversation transcript' }),
      ).toContainText('Current chat is ready.');
      const existing = await stationJson<{
        data: OrchestrationSessionSummary[];
      }>(stations.source, '/api/orchestration/sessions/read-model');
      const summaries: OrchestrationSessionSummary[] = ['first', 'latest'].map(
        (name, index) => ({
          threadId: 'external:claude:inbox-' + name,
          provider: 'claude',
          controlMode: 'read-only-attached',
          status: 'ready',
          lifecycleState: 'idle',
          hasActiveTurn: false,
          answerability: { answerable: true },
          attachedSource: {
            kind: 'claude-transcript',
            externalSessionId: 'inbox-' + name,
            affinity: { kind: 'fixture-home', ref: 'inbox-fixture' },
          },
          isLoaded: true,
          isPersisted: true,
          eventCount: 2,
          displayTitle:
            name === 'first' ? 'First cold selection' : 'Latest cold selection',
          createdAt: '2026-11-05T00:00:00Z',
          updatedAt: '2026-11-05T00:00:0' + index + 'Z',
        }),
      );
      await page.route('**/api/orchestration/sessions/read-model', (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({
              json: { success: true, data: [...existing.data, ...summaries] },
            })
          : rejectUnexpectedFixtureRequest(route),
      );
      let releaseFirst: () => void = () => {};
      let firstRequestObserved = false;
      const released = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      for (const [index, session] of summaries.entries()) {
        const id = encodeURIComponent(session.threadId);
        const turns = buildLongSessionTurns({
          threadId: session.threadId,
          provider: 'claude',
          turnCount: 1,
          replyText: () =>
            index === 0 ? 'Old reader response' : 'Latest reader response',
        });
        await mockRuntimeConversation(page, {
          id: session.threadId,
          agentSlug: 'connection-qualification',
          title: session.displayTitle!,
          provider: 'claude',
          model: 'fixture',
          canContinue: false,
          turns: () => turns,
        });
        await page.route(
          '**/api/orchestration/sessions/' + id,
          async (route) => {
            if (route.request().method() !== 'GET')
              return rejectUnexpectedFixtureRequest(route);
            if (index === 0) {
              firstRequestObserved = true;
              await released;
            }
            return route.fulfill({
              json: { success: true, data: { session, events: [] } },
            });
          },
        );
        await page.route(
          '**/api/orchestration/sessions/' + id + '/event-window**',
          createLongSessionEventWindowHandler({
            threadId: session.threadId,
            provider: 'claude',
            availableTurns: () => turns,
          }),
        );
      }
      await page.reload();
      await expect(
        page.getByRole('log', { name: 'Conversation transcript' }),
      ).toContainText('Current chat is ready.');
      const inbox = await ensureConnectionInboxOpen(page);
      if (layout === 'mobile')
        await page
          .getByTestId('chat-dock-mobile-header')
          .getByRole('button', { name: 'Search chats', exact: true })
          .click();
      const search = inbox.getByRole('searchbox', {
        name: layout === 'mobile' ? 'Search chats and tasks' : 'Search chats',
        exact: true,
      });
      if (layout === 'mobile') await expect(search).toBeFocused();
      await search.fill('First cold');
      await expect(
        inbox.getByRole('button', { name: /^Latest cold selection\b/ }),
      ).toHaveCount(0);
      await inbox
        .getByRole('button', { name: /^First cold selection\b/ })
        .focus();
      await page.keyboard.press('Enter');
      try {
        await expect.poll(() => firstRequestObserved).toBe(true);
        if (layout === 'mobile') await ensureConnectionInboxOpen(page);
        await search.fill('Latest cold');
        const latest = inbox.getByRole('button', {
          name: /^Latest cold selection\b/,
        });
        await latest.focus();
        await expect(latest).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('session-detail')).toContainText(
          'Latest reader response',
        );
        const committedUrl = page.url();
        const oldResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
            '/api/orchestration/sessions/' +
              encodeURIComponent(summaries[0]!.threadId),
        );
        releaseFirst();
        expect((await oldResponse).status()).toBe(200);
        await expect(page.getByTestId('session-detail')).toContainText(
          'Latest reader response',
        );
        await expect(page.getByTestId('session-detail')).not.toContainText(
          'Old reader response',
        );
        expect(page.url()).toBe(committedUrl);
        expect(
          await page.evaluate(
            () =>
              document.activeElement?.isConnected &&
              document.activeElement !== document.body,
          ),
        ).toBe(true);
        if (layout === 'mobile') await ensureConnectionInboxOpen(page);
        await search.fill('First cold');
        const firstTitle = 'First cold selection';
        const firstRow = inbox.getByRole('button', {
          name: /^First cold selection\b/,
        });
        await expect(firstRow).toBeVisible();
        const detailsSheet = page.getByRole('dialog', {
          name: 'Details for ' + firstTitle,
          exact: true,
        });
        const openMobileDetails = async () => {
          await firstRow.press('Shift+F10');
          await expect(firstRow).toHaveAttribute('aria-pressed', 'true');
          const more = inbox
            .getByRole('region', {
              name: 'Selected conversations',
              exact: true,
            })
            .getByRole('button', { name: 'More for selected conversations' });
          const bounds = await more.boundingBox();
          expect(bounds?.width).toBeGreaterThanOrEqual(44);
          expect(bounds?.height).toBeGreaterThanOrEqual(44);
          await more.click();
          await page
            .getByRole('menuitem', { name: 'Details', exact: true })
            .click();
          await expect(detailsSheet).toBeVisible();
        };
        if (layout === 'mobile') {
          await openMobileDetails();
          await detailsSheet
            .getByRole('button', { name: /^In 1 hour\s*,/ })
            .click();
        } else {
          await firstRow.hover();
          await inbox
            .getByRole('button', {
              name: 'Actions for ' + firstTitle,
              exact: true,
            })
            .click();
          await page.getByRole('menuitem', { name: /^In 1 hour\s*,/ }).click();
        }
        // A search opens every group, so what it finds is there to see.
        await expect(
          inbox
            .getByRole('region', { name: /^Snoozed/ })
            .getByRole('button', { name: /^First cold selection\b/ }),
        ).toBeVisible();
        if (layout === 'desktop') {
          await firstRow.hover();
          await inbox
            .getByRole('button', {
              name: 'Actions for ' + firstTitle,
              exact: true,
            })
            .click();
          await page
            .getByRole('menuitem', { name: 'Wake now', exact: true })
            .click();
        } else {
          await openMobileDetails();
          await detailsSheet
            .getByRole('button', { name: 'Wake now', exact: true })
            .click();
        }
        await expect(firstRow).toBeVisible();
        if (layout === 'mobile') {
          await openMobileDetails();
          await detailsSheet
            .getByRole('button', { name: 'Mark done', exact: true })
            .click();
        } else {
          await firstRow.hover();
          await inbox
            .getByRole('button', {
              name: 'Actions for ' + firstTitle,
              exact: true,
            })
            .click();
          await page
            .getByRole('menuitem', { name: 'Mark done', exact: true })
            .click();
        }
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        await expect(firstRow).toBeVisible();
        await search.fill('');
        await captureConnectionState(
          page,
          testInfo,
          layout + '-inbox-latest-selection',
          'inbox',
        );
      } finally {
        releaseFirst();
      }
    },
  );
}
