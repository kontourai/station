import { randomUUID } from 'node:crypto';
import { PEER_CHAT_UPLOAD_GRANT_HEADER } from '@kontourai/station-contracts/peer-chat';
import type { DelegatedTaskHandle } from '@kontourai/station-sdk/client';
import { expect, type Locator, type Page } from '@playwright/test';
import { ensureChatDockOpen } from './helpers/agents-journey';
import {
  captureConnectionState,
  ensureConnectionInboxOpen,
  expectChatStation,
  startConnectionChat,
  stationJson,
  test,
} from './helpers/peer-chat-stations';
import { FIRST_RENDER_TIMEOUT_MS } from './helpers/region-placement';

/** The line on a message whose send got no answer. */
const noAnswerYet = (page: Page) =>
  page.locator('.chat-messages .message-delivery__label').filter({
    hasText: /^No answer yet\. Resends only if it never arrived\.$/,
  });

test.setTimeout(600_000);

// The Station engine accepts images; document input is model-dependent.
const QUALIFICATION_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('owner Device chats through a real Station delegation and keeps target refusal separate from source authentication', async ({
  page,
  stations,
}, testInfo) => {
  test.setTimeout(600_000);
  const { receiver, source, streams } = stations;
  const receipt = await startConnectionChat(
    page,
    'relay',
    'Check the receiver project.',
  );
  expect(receipt.conversationId).toBeTruthy();
  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  await expect.poll(() => streams.length).toBe(1);
  expect(streams[0]!.station).toBe('receiver');
  streams[0]!.stream.text('Receiver streamed this before completion.');
  await expect(transcript).toContainText(
    'Receiver streamed this before completion.',
  );
  await expectChatStation(page, 'Receiver');
  await expect(
    page.getByRole('status', {
      name: "Reading this chat's record",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Could not read this Station's chat records", {
      exact: true,
    }),
  ).toHaveCount(0);
  await captureConnectionState(page, testInfo, 'relay-streaming');
  const sourceSessions = await stationJson<{ data: unknown[] }>(
    source,
    '/api/orchestration/sessions',
  );
  expect(sourceSessions.data).toEqual([]);
  // A real read-only tool request still follows the receiver's approval policy.
  expect(streams[0]!.offeredTools).toContain(
    'stationDocs_listStationDocsTopics',
  );
  streams[0]!.stream.tool(
    'stationDocs_listStationDocsTopics',
    {},
    'receiver-topics',
  );
  streams[0]!.stream.finish('tool_calls');
  await expect(
    page.getByRole('button', { name: 'Allow once', exact: true }),
  ).toBeEnabled();
  await captureConnectionState(page, testInfo, 'relay-approval');
  await page.getByRole('button', { name: 'Allow once', exact: true }).click();
  await expect.poll(() => streams.length).toBe(2);
  streams[1]!.stream.text('The approved receiver tool completed.');
  streams[1]!.stream.finish();
  await expect(transcript).toContainText(
    'The approved receiver tool completed.',
  );
  const composer = page.getByPlaceholder(/^Write a message/);
  await expect(composer).toBeEditable();
  await captureConnectionState(page, testInfo, 'relay-idle');
  await composer.fill('Follow up on the same receiver conversation.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => streams.length).toBe(3);
  streams[2]!.stream.text('This turn remains running until Stop.');
  await expect(transcript).toContainText(
    'This turn remains running until Stop.',
  );
  await page.evaluate(() =>
    window.stationConnectionFaults.holdEventReconnects(),
  );
  await expect(
    page
      .getByRole('region', { name: 'Conversation status', exact: true })
      .getByRole('button', { name: 'Reconnecting', exact: true }),
  ).toBeVisible();
  await captureConnectionState(page, testInfo, 'relay-reconnect');
  await page.evaluate(() =>
    window.stationConnectionFaults.disconnectObservation(true),
  );
  streams[2]!.stream.text('Receiver text retained during disconnect.');
  await expect(transcript).not.toContainText(
    'Receiver text retained during disconnect.',
  );
  await page.evaluate(() => {
    window.stationConnectionFaults.disconnectObservation(false);
    window.stationConnectionFaults.releaseEventReconnects();
  });
  await expect(transcript).toContainText(
    'Receiver text retained during disconnect.',
  );
  await page
    .getByRole('button', { name: 'Stop the current turn', exact: true })
    .click();
  await expect(composer).toBeEditable();
  await page.reload();
  await expect(transcript).toContainText(
    'The approved receiver tool completed.',
  );
  await expect(composer).toBeEditable();
  const prepared = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith('/attachment-staging/prepare'),
  );
  const uploaded = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      /\/attachment-staging\/stage_/.test(response.url()),
  );
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  await (await chooser).setFiles({
    name: 'qualification.png',
    mimeType: 'image/png',
    buffer: QUALIFICATION_IMAGE,
  });
  expect((await prepared).ok()).toBe(true);
  const upload = await uploaded;
  expect(upload.ok()).toBe(true);
  expect(
    Boolean(await upload.request().headerValue(PEER_CHAT_UPLOAD_GRANT_HEADER)),
  ).toBe(true);
  expect(new URL(upload.url()).pathname).toContain('/chat-api/');
  await composer.fill('Read the staged qualification attachment.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => streams.length).toBe(4);
  streams[3]!.stream.text('The receiver accepted the attachment turn.');
  streams[3]!.stream.finish();
  await expect(transcript).toContainText(
    'The receiver accepted the attachment turn.',
  );
  // The turn must be settled before its events are cut: the lost send below
  // is the next turn, not this one's unobserved completion.
  await expect(composer).toBeEditable();
  const keyedSends: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname.endsWith('/api/orchestration/chat')
    ) {
      const body = request.postDataJSON() as { clientTurnId?: string };
      if (body.clientTurnId) keyedSends.push(body.clientTurnId);
    }
  });
  await page.evaluate(() =>
    window.stationConnectionFaults.disconnectEvents(true),
  );
  await page.evaluate(() => window.stationConnectionFaults.loseNextSend());
  await composer.fill(
    'Resolve this lost acknowledgement without a second turn.',
  );
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => streams.length).toBe(5);
  // Station looks by itself, so the message says that and offers no Check.
  await expect(noAnswerYet(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Check/ })).toHaveCount(0);
  await captureConnectionState(page, testInfo, 'relay-uncertain');
  await page.evaluate(() =>
    window.stationConnectionFaults.disconnectObservation(true),
  );
  streams[4]!.stream.text('The uncertain send ran exactly once.');
  streams[4]!.stream.finish();
  await page.reload();
  await page.getByRole('button', { name: 'Waiting · 1', exact: true }).click();
  const queue = page.getByRole('dialog', {
    name: 'Waiting messages',
    exact: true,
  });
  const pendingMessages = queue.getByRole('region', {
    name: 'Pending messages',
    exact: true,
  });
  await expect(
    pendingMessages.getByText('A pending message needs review', {
      exact: true,
    }),
  ).toBeAttached();
  await expect(
    pendingMessages.getByRole('button', { name: /^Check/ }),
  ).toHaveCount(0);
  await queue
    .getByRole('button', { name: 'Close waiting messages', exact: true })
    .click();
  await page.evaluate(() =>
    window.stationConnectionFaults.disconnectObservation(false),
  );
  // A transport reconnect can restore the reply before a failed read needs
  // manual repair. Either way, require the same single reply and send.
  const reply = transcript.getByText('The uncertain send ran exactly once.', {
    exact: true,
  });
  const resync = page
    .getByRole('region', { name: 'Conversation status', exact: true })
    .getByRole('button', { name: /resync this conversation/ });
  await expect(reply.or(resync).first()).toBeVisible();
  if (!(await reply.isVisible())) await resync.click();
  await expect(reply).toBeVisible();
  await expect(composer).toBeEditable();
  expect(keyedSends).toHaveLength(1);
  expect(new Set(keyedSends).size).toBe(1);
  expect(streams).toHaveLength(5);
  await composer.fill('Keep this draft when the preview is off.');
  await stationJson(
    source,
    '/api/feature-previews/paired-station-chats',
    'PUT',
    { enabled: false },
  );
  await page.reload();
  await expect(
    page.getByText('The approved receiver tool completed.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Keep this draft when the preview is off.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Open Feature previews', exact: true }),
  ).toBeVisible();
  await expect(composer).toHaveCount(0);
  await captureConnectionState(page, testInfo, 'relay-preview-off');
  expect(streams).toHaveLength(5);
  await stationJson(
    source,
    '/api/feature-previews/paired-station-chats',
    'PUT',
    { enabled: true },
  );
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Send', exact: true }),
  ).toBeEnabled({ timeout: FIRST_RENDER_TIMEOUT_MS });
  await expect(composer).toBeEditable();
  // Narrow the actual receiver grant, keeping its read authority for definite refusal.
  await stationJson(
    receiver,
    `/api/pairing/devices/${encodeURIComponent(stations.delegationDeviceId)}/scope`,
    'POST',
    { scope: ['orchestration:read'] },
  );
  await composer.fill('Keep this refused message editable.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(transcript).toContainText(
    "Receiver didn't accept this message.",
  );
  await expect(transcript).not.toContainText('could not confirm');
  await expect(page.getByText(/insufficient_scope/)).toBeHidden();
  await expect(page.getByRole('button', { name: /^Check/ })).toHaveCount(0);
  await expect(composer).toBeEditable();
  await captureConnectionState(page, testInfo, 'relay-refused');
  const sourceAuthority = await page.request.get(
    `${source.ui}/api/auth/authority`,
  );
  expect(sourceAuthority.ok()).toBe(true);
  expect(await sourceAuthority.json()).toMatchObject({
    grant: { kind: 'device', deviceId: stations.sourceDeviceId },
  });
  expect(streams).toHaveLength(5);
  const refusedPreparation = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith('/attachment-staging/prepare'),
  );
  const refusedChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  await (await refusedChooser).setFiles({
    name: 'refused.png',
    mimeType: 'image/png',
    buffer: QUALIFICATION_IMAGE,
  });
  expect((await refusedPreparation).status()).toBe(424);
  await expect(
    page.getByText(/Upload failed|Upload didn't finish/, { exact: true }),
  ).toBeVisible();
  // Source revocation is a separate authority failure, never attributed to R.
  await stationJson(
    source,
    `/api/pairing/devices/${encodeURIComponent(stations.sourceDeviceId)}`,
    'DELETE',
  );
  const sourceRevoked = await page.request.get(
    `${source.ui}/api/auth/authority`,
  );
  expect(sourceRevoked.status()).toBe(401);
  await page.reload();
  await expect(
    page
      .getByRole('region', { name: 'Station access required' })
      .getByRole('heading', { name: 'Connect to your Station', exact: true }),
  ).toBeVisible();
});

test('an authorized sender follows up on a completed peer task from Chats without changing its outcome', async ({
  page,
  stations,
}) => {
  const { source, receiverId, streams } = stations;
  await stationJson(
    source,
    '/api/feature-previews/station-fleet-dashboard',
    'PUT',
    { enabled: true },
  );
  const prompt = 'Prepare the release notes';
  const firstReply = 'The release notes are ready.';
  const dispatch = await page.request.post(
    `${source.ui}/api/orchestration/delegations`,
    {
      headers: { Origin: source.ui },
      data: {
        prompt,
        clientTurnId: randomUUID(),
        target: {
          environment: { kind: 'saved', id: receiverId },
          agent: 'connection-qualification',
          workspace: { kind: 'project', projectSlug: 'receiver-work' },
        },
      },
    },
  );
  expect(dispatch.ok()).toBe(true);
  const { data: task }: { data: DelegatedTaskHandle } = await dispatch.json();
  expect(task.environment.id).toBe(receiverId);
  expect(task.conversationId).toBeTruthy();
  await expect.poll(() => streams.length).toBe(1);
  expect(streams[0]!.station).toBe('receiver');
  streams[0]!.stream.text(firstReply);
  streams[0]!.stream.finish();

  // On a phone, Chats opens to the list until the user chooses a task.
  await page.setViewportSize({ width: 390, height: 900 });
  const taskRow = async () => {
    await ensureChatDockOpen(page);
    const inbox = await ensureConnectionInboxOpen(page);
    const row = inbox.getByTestId('inbox-row').filter({ hasText: prompt });
    await expect(row.getByTestId('inbox-row-status')).toContainText('Done', {
      timeout: 125_000,
    });
    await expect(row.getByText('Receiver', { exact: true })).toBeVisible();
    return row.getByRole('button', { name: new RegExp(`^${prompt}`) });
  };
  await page.reload();
  const openTask = await taskRow();
  const remote = `/api/environments/peers/${receiverId}/chat-api/api`;
  const id = encodeURIComponent(task.conversationId);
  const [opened] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
        `${remote}/conversations/${id}/open`,
    ),
    openTask.click(),
  ]);
  expect(await opened.json()).toMatchObject({
    data: {
      status: 'resolved',
      canContinue: true,
      callerAccess: { continue: true },
      conversation: { id: task.conversationId },
    },
  });
  const detail = page.getByTestId('session-detail');
  const transcript = detail.getByRole('log', {
    name: 'Conversation transcript',
  });
  await expect(transcript).toContainText(firstReply);
  const composer = detail.getByRole('textbox', {
    name: 'Message',
    exact: true,
  });
  await expect(composer).toBeEditable();
  const followUp = 'Which platforms passed?';
  await composer.fill(followUp);
  const [accepted] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname ===
          `${remote}/orchestration/chat/${id}/continue`,
    ),
    detail.getByRole('button', { name: 'Send', exact: true }).click(),
  ]);
  expect(accepted.ok()).toBe(true);
  expect(await accepted.json()).toMatchObject({
    data: { conversationId: task.conversationId },
  });
  await expect.poll(() => streams.length).toBe(2);
  expect(streams[1]!.station).toBe('receiver');
  expect(JSON.stringify(streams[1]!.request)).toContain(followUp);
  const answer = 'Desktop and phone both passed.';
  streams[1]!.stream.text(answer);
  streams[1]!.stream.finish();
  await expect(transcript).toContainText(answer);
  await expect(composer).toBeEditable();
  const checkTaskDetails = async () => {
    const sheet = page.getByRole('dialog', { name: 'This chat' });
    const evidence = sheet.getByRole('region', { name: 'Task', exact: true });
    await expect(
      evidence.getByRole('status').filter({ hasText: 'Done' }),
    ).toBeVisible();
    await expect(evidence.getByTitle('Station: Receiver')).toBeVisible();
    await expect(
      evidence.getByRole('button', { name: 'Copy ID', exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(
      sheet.getByText(/Open project|Terminal|Change model|Usage|Files/, {
        exact: true,
      }),
    ).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Close details' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(composer).toBeEditable();
  };
  await page.getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'This chat', exact: true }).click();
  await checkTaskDetails();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(composer).toBeEditable();
  await expect(transcript).toContainText(answer);
  // The same Details entry opens the sender's evidence, with no host actions.
  await expect(detail.getByText('Task conversation')).toHaveCount(0);
  await expect(detail.getByTestId('session-details-disclosure')).toHaveCount(0);
  await expect(
    page.getByText('Task on Receiver', { exact: true }),
  ).toBeVisible();
  const context = page.getByRole('button', { name: 'This chat', exact: true });
  await context.click();
  await checkTaskDetails();
  // The same sender can still read the conversation after losing write access.
  await stationJson(
    stations.receiver,
    `/api/pairing/devices/${encodeURIComponent(stations.delegationDeviceId)}/scope`,
    'POST',
    { scope: ['orchestration:read'] },
  );
  const readOnly = detail.getByText('Read only', { exact: true });
  await expect(readOnly).toBeVisible({ timeout: 35_000 });
  await expect(composer).toHaveCount(0);
  await expect(transcript).toContainText(answer);
  const denied = await page.request.post(accepted.url(), {
    headers: { Origin: source.ui },
    data: { ...accepted.request().postDataJSON(), clientTurnId: randomUUID() },
  });
  expect(denied.status()).toBe(424);
  expect(await denied.json()).toMatchObject({
    details: {
      failureAuthority: 'target',
      environmentId: receiverId,
      remoteStatus: 403,
      disposition: 'refused-before-dispatch',
    },
  });
  const reopened = await page.request.get(opened.url());
  expect(await reopened.json()).toMatchObject({
    data: {
      status: 'resolved',
      callerAccess: { continue: false },
      conversation: { id: task.conversationId },
    },
  });
  await page.reload();
  await (await taskRow()).click();
  await expect(transcript).toContainText(firstReply);
  await expect(transcript).toContainText(answer);
  await expect(readOnly).toBeVisible();
  await expect(composer).toHaveCount(0);
  expect(streams).toHaveLength(2);
});

test('a paired Station shows how its machine is coping only while its owner shares it', async ({
  page,
  stations,
}) => {
  const { source, receiver, delegationDeviceId } = stations;
  await stationJson(
    source,
    '/api/feature-previews/station-fleet-dashboard',
    'PUT',
    { enabled: true },
  );
  const share = (shared: boolean) =>
    stationJson(
      receiver,
      `/api/pairing/devices/${encodeURIComponent(delegationDeviceId)}/machine-load`,
      'POST',
      { shared },
    );
  const openFleet = async () => {
    const answered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
        '/api/environments/peers/machine-load',
    );
    await page.goto(`${source.ui}/station/fleet`);
    expect((await answered).ok()).toBe(true);
    return page.getByRole('article', { name: 'Receiver', exact: true });
  };
  const loadOf = (card: Locator) =>
    card.getByRole('region', { name: 'Machine load', exact: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  // This connection was approved without the choice, as every older one was.
  let card = await openFleet();
  await expect(loadOf(card)).toHaveCount(0);
  await card.getByRole('button', { name: 'Connection details' }).click();
  await expect(card.getByText(/turn on Share machine load/)).toBeVisible();
  // The open Station still shows its own.
  const own = loadOf(
    page
      .getByRole('region', { name: 'Execution hosts' })
      .getByRole('article')
      .first(),
  );
  await expect(own.getByRole('meter')).toHaveCount(3);

  await share(true);
  card = await openFleet();
  await expect(loadOf(card).getByRole('meter')).toHaveCount(3);
  await expect(loadOf(card).getByText(/free of/)).toHaveCount(2);

  await share(false);
  await page.setViewportSize({ width: 1440, height: 900 });
  card = await openFleet();
  await expect(card).toBeVisible();
  // A reading already taken can be reused until the next refresh.
  await expect(loadOf(card)).toHaveCount(0, { timeout: 25_000 });
});

test('a settled relay chat reads only through its tunnel and is not re-negotiated by health ticks', async ({
  page,
  stations,
}, testInfo) => {
  // Wide enough that the session context card (pull requests, Scheduled)
  // sits beside the transcript, as on the desktop client.
  await page.setViewportSize({ width: 1680, height: 1000 });
  const { streams } = stations;
  const responses: Array<{ url: string; status: number }> = [];
  page.on('response', (response) =>
    responses.push({ url: response.url(), status: response.status() }),
  );
  const requests: string[] = [];
  page.on('request', (request) =>
    requests.push(new URL(request.url()).pathname),
  );
  const receipt = await startConnectionChat(page, 'relay', 'Settle here.');
  const conversationId = receipt.conversationId!;
  await expect.poll(() => streams.length).toBe(1);
  streams[0]!.stream.text(
    [
      'Settled receiver reply.',
      '```station-task-proposal',
      JSON.stringify({
        title: 'Review the release notes',
        goal: 'Describe the new connection settings.',
        doneWhen: ['Each step names the correct Station.'],
        firstStep: 'Check the pairing instructions.',
      }),
      '```',
    ].join('\n'),
  );
  streams[0]!.stream.finish();
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('Settled receiver reply.');
  const proposal = page.getByRole('region', { name: 'Task proposal' });
  await expect(proposal).toContainText('Each step names the correct Station.');
  await expect(proposal).toContainText(
    'Open this chat on Receiver to create this Task.',
  );
  await expect(
    proposal.getByRole('button', { name: 'Create Task' }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Good response' })).toHaveCount(
    0,
  );
  await captureConnectionState(page, testInfo, 'relay-proposal');
  const negotiations = () =>
    responses.filter((entry) => entry.url.endsWith('/chat-connection')).length;
  const settled = negotiations();
  expect(settled).toBeGreaterThan(0);
  // Two connection health ticks re-create the saved profiles. Each one used
  // to re-resolve the relay: a new descriptor, a new event stream, and every
  // conversation read refetched.
  for (let tick = 0; tick < 2; tick += 1)
    await page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/system/identity',
      { timeout: 30_000 },
    );
  expect(negotiations()).toBe(settled);
  const ids = [conversationId, encodeURIComponent(conversationId)];
  const conversationReads =
    /\/(stats|summary|checkpoints|skill-experience)(\?|$)|\/api\/conversation-pull-requests\/|\/api\/orchestration\/agent-schedule\//;
  const refused = responses.filter(
    (entry) =>
      entry.status >= 400 &&
      conversationReads.test(entry.url) &&
      ids.some((id) => entry.url.includes(id)),
  );
  expect(refused).toEqual([]);
  // The relay exposes the Project list and chat reads. A matching slug or
  // turn on the sender cannot supply the receiver's details or Basis.
  expect(
    requests.filter(
      (path) =>
        /\/api\/projects\/receiver-work(?:\/chat-defaults)?$/.test(path) ||
        /\/chat-api\/api\/orchestration\/sessions\/[^/]+\/continuity$/.test(
          path,
        ) ||
        path.endsWith('/api/feedback/ratings') ||
        /\/api\/tasks\/sessions\/[^/]+\/relations$/.test(path) ||
        (path.endsWith('/basis') && ids.some((id) => path.includes(id))),
    ),
  ).toEqual([]);
  // The checkpoint read the transcript owns still reaches the receiver.
  expect(
    responses.some(
      (entry) =>
        entry.status === 200 &&
        /\/chat-api\/api\/orchestration\/sessions\/[^/]+\/checkpoints\?revision=/.test(
          entry.url,
        ),
    ),
  ).toBe(true);
});
