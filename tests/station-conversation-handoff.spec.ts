import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PeerConversationHandoffReceiptV1 } from '@kontourai/station-contracts/peer-chat';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { stationRootForLiveHome } from './helpers/live-station-task';
import {
  addDirectReceiver,
  startConnectionChat,
  stationJson,
  test,
} from './helpers/peer-chat-stations';

// The source Station needs its own model to hold the conversation first.
test.use({ hostModel: true, hostCheckpoints: true });
test.setTimeout(600_000);

/** Reviewed by hand: the handoff picker and the continued chat, both themes, two widths. */
async function shoot(page: Page, testInfo: TestInfo, name: string) {
  const original = page.viewportSize();
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const file = `${name}-${width}-${scheme}.png`;
      await page.screenshot({
        path: testInfo.outputPath(file),
        animations: 'disabled',
      });
      // A passing run's output is removed; this keeps the reviewed images.
      const keep = process.env.MACHINE_HANDOFF_SHOT_DIR;
      if (keep) {
        mkdirSync(keep, { recursive: true });
        copyFileSync(testInfo.outputPath(file), join(keep, file));
      }
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  if (original) await page.setViewportSize(original);
}

test('a handoff keeps its peer identity alongside a direct pairing and reuses the imported chat on retry', async ({
  page,
  stations,
}, testInfo) => {
  const { source, receiverId, streams } = stations;
  await addDirectReceiver(page, stations.receiver);
  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  const handoffPath = `/api/environments/peers/${receiverId}/conversation-handoffs`;
  const initialChat = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/orchestration/chat',
  );
  const sourceChat = await startConnectionChat(
    page,
    'host-project',
    'Plan the receiver migration in two steps.',
  );
  await expect.poll(() => streams.length).toBe(1);
  expect(streams[0]!.station).toBe('source');
  streams[0]!.stream.text(
    'Step one: copy the schema. Step two: switch traffic.',
  );
  // Another tab can ask while this provider is still streaming.
  await expect(transcript).toContainText('Step two: switch traffic.');
  const start = (await initialChat).request();
  const headers = Object.fromEntries(
    Object.entries(await start.allHeaders()).filter(
      ([name]) => name === 'content-type' || name.startsWith('x-'),
    ),
  );
  const postHandoff = (body: string) =>
    page.evaluate(
      async ({ url, body, headers }) => {
        const response = await fetch(url, {
          method: 'POST',
          headers,
          body,
          credentials: 'include',
        });
        return { status: response.status, body: await response.json() };
      },
      { url: new URL(handoffPath, start.url()).href, body, headers },
    );
  const busy = await postHandoff(
    JSON.stringify({
      idempotencyKey: 'while-streaming',
      conversationId: sourceChat.conversationId,
      targetAgent: start.postDataJSON().target.agent,
    }),
  );
  expect(busy.status).toBe(409);
  expect(busy.body.code).toBe('conversation_handoff_predecessor_busy');
  expect(streams).toHaveLength(1);
  const latestCheckpoint = async () => {
    const result = await stationJson<{
      data: Array<{
        baseline?: { objectStatus?: string };
        settle?: { objectStatus?: string };
      }>;
    }>(
      source,
      `/api/orchestration/sessions/${encodeURIComponent(sourceChat.sessionId)}/checkpoints`,
    );
    return result.data.at(-1);
  };
  await expect
    .poll(async () => (await latestCheckpoint())?.baseline?.objectStatus, {
      timeout: 30_000,
    })
    .toBe('ok');
  writeFileSync(
    join(stationRootForLiveHome(source.home), 'source-work', 'README.md'),
    'Carry this uncommitted line.\n',
  );
  streams[0]!.stream.finish();
  await expect
    .poll(async () => (await latestCheckpoint())?.settle?.objectStatus, {
      timeout: 30_000,
    })
    .toBe('ok');
  await expect(transcript).toContainText('Step two: switch traffic.');
  await expect(page.getByPlaceholder(/^Type a message/)).toBeEditable();

  // Continuing with another Agent opens from the composer's `+` (#6559).
  await page
    .getByRole('button', { name: 'Composer actions', exact: true })
    .click();
  await page
    .getByRole('menu', { name: 'Composer actions' })
    .getByRole('menuitem', { name: /^Continue with another agent/ })
    .click();
  const picker = page.getByRole('dialog', { name: 'Switch agent' });
  await expect(picker).toBeVisible();
  const peerProjects = `/api/environments/peers/${receiverId}/chat-api/api/projects`;
  const projectRequest = page.waitForRequest(
    (request) =>
      request.method() === 'GET' &&
      (new URL(request.url()).pathname === peerProjects ||
        request.url() === `${stations.receiver.api}/api/projects`),
  );
  await picker
    .getByRole('radiogroup', { name: 'Station' })
    .getByRole('radio', { name: 'Receiver' })
    .check();
  // Choosing another Station makes it a move, and the dialog says so.
  const dialog = page.getByRole('dialog', { name: 'Continue elsewhere' });
  await expect(dialog).toBeVisible();
  const project = dialog.getByLabel('Project on Receiver');
  await expect(project).toBeEnabled();
  expect(new URL((await projectRequest).url()).pathname).toBe(peerProjects);
  await project.selectOption({ label: 'Receiver work' });
  const submit = dialog.getByRole('button', {
    name: 'Continue on Receiver',
    exact: true,
  });
  await expect(submit).toBeEnabled();
  await dialog.getByRole('button', { name: 'Details' }).click();
  await expect(dialog).toContainText('Files · Tool output · Attachments');
  await shoot(page, testInfo, 'picker');
  await dialog.getByRole('button', { name: 'Details' }).click();
  await dialog
    .getByRole('button', { name: 'Review last turn’s patch' })
    .click();
  await expect(dialog.getByLabel('Last turn patch')).toHaveValue(
    /\+Carry this uncommitted line\./,
  );
  const include = dialog.getByRole('checkbox', {
    name: 'Include patch as context on Receiver',
  });
  await expect(include).not.toBeChecked();
  await include.check();
  await shoot(page, testInfo, 'checkpoint');
  expect(streams).toHaveLength(1);

  const handoff = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === handoffPath,
  );
  const relayedChat = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname ===
        `/api/environments/peers/${receiverId}/chat-api/api/orchestration/chat`,
  );
  await submit.click();
  const handoffResponse = await handoff;
  expect(handoffResponse.status()).toBe(200);
  const receipt = (
    (await handoffResponse.json()) as {
      data: PeerConversationHandoffReceiptV1;
    }
  ).data;
  expect(receipt).toMatchObject({
    environmentId: receiverId,
    carriedMessages: 2,
    checkpointDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    omittedMessages: 0,
    idempotent: false,
  });
  // The first turn goes to the imported conversation, through the relay.
  const chatResponse = await relayedChat;
  expect(chatResponse.ok()).toBe(true);
  expect(chatResponse.request().postDataJSON()).toMatchObject({
    conversationId: receipt.conversationId,
    target: {
      environment: { kind: 'current' },
      workspace: { kind: 'project', projectSlug: 'receiver-work' },
    },
  });

  // The receiver's engine is told what came before.
  await expect.poll(() => streams.length).toBe(2);
  expect(streams[1]!.station).toBe('receiver');
  const seen = JSON.stringify(streams[1]!.request);
  expect(seen).toContain('Plan the receiver migration in two steps.');
  expect(seen).toContain('Step two: switch traffic.');
  expect(seen).toContain('> +Carry this uncommitted line.');
  streams[1]!.stream.text('Receiver here: starting with step one.');
  streams[1]!.stream.finish();
  await expect(transcript).toContainText(
    'Receiver here: starting with step one.',
  );
  await expect(page.getByText('Via Receiver', { exact: true })).toBeVisible();
  await expect(page.getByPlaceholder(/^Type a message/)).toBeEditable();
  await shoot(page, testInfo, 'continued');

  // The receiver owns the new conversation: after a reload the dock reads it
  // back from there. A relayed tab reads events only, so it shows messages
  // from the handoff on; the carried rows are the receiver's own record and
  // reached its engine (asserted above).
  await page.reload();
  await expect(transcript).toContainText(
    'Receiver here: starting with step one.',
  );
  await expect(transcript).toContainText(
    'You are taking over this conversation.',
  );
  await expect(page.getByText('Via Receiver', { exact: true })).toBeVisible();
  await shoot(page, testInfo, 'continued-reloaded');
  // The source conversation is left as it was: still one Session there.
  const sourceSessions = await stationJson<{ data: unknown[] }>(
    source,
    '/api/orchestration/sessions',
  );
  expect(sourceSessions.data).toHaveLength(1);

  // A retry of the same request (a lost answer) creates nothing new.
  const replay = await postHandoff(handoffResponse.request().postData() ?? '');
  expect(replay.status).toBe(200);
  expect(replay.body.data).toMatchObject({
    conversationId: receipt.conversationId,
    idempotent: true,
  });
  expect(streams).toHaveLength(2);
});
