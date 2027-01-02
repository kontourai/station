import { setTimeout as pause } from 'node:timers/promises';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { buildLongSessionTurns } from '../fixtures/long-session';
import { echoTimes, type Frame, keyFrames } from './composer-echo';
import { rejectUnexpectedFixtureRequest } from './fixture-audit';
import { installJourneyProfile, profileJourney } from './journey-profile';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  seedActiveChats,
  waitForMockOrchestrationSse,
} from './orchestration';
import { closeRunSetup } from './run-setup';
import { mockRuntimeConversation } from './runtime-conversation-fixture';

export const replayThreads = Array.from(
  { length: 5 },
  (_, i) => `replay-${i + 1}`,
);
const probes = 60;
const prefix = 'Draft ';
const title = (id: string) => `Review ${id}`;

async function seedReplay(page: Page) {
  await installJourneyProfile(page);
  await installMockOrchestrationSse(page, { generalEvents: true });
  const shared = {
    agentSlug: 'station',
    provider: 'codex',
    model: 'model-selected',
    projectSlug: 'default',
  };
  const chats = replayThreads.map((id) => ({
    ...shared,
    sessionId: `station:${id}`,
    orchestrationSessionStarted: true,
    currentSessionId: id,
    conversationId: id,
    title: title(id),
    projectName: 'Default',
  }));
  await seedActiveChats(page, chats);
  const sessions = chats.map((chat) => ({
    threadId: chat.conversationId,
    conversationId: chat.conversationId,
    displayTitle: chat.title,
    provider: shared.provider,
    model: shared.model,
    assignedAgentSlug: shared.agentSlug,
    projectSlug: shared.projectSlug,
    status: 'ready',
    lifecycleState: 'idle',
    controlMode: 'station-owned',
    answerability: { answerable: true },
    isLoaded: true,
    isPersisted: true,
    createdAt: '2026-07-19T10:00:00Z',
    updatedAt: new Date().toISOString(),
    eventCount: 2,
  }));
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { success: true, data: sessions } })
      : rejectUnexpectedFixtureRequest(route),
  );
  for (const session of sessions) {
    const id = session.threadId;
    const turns = buildLongSessionTurns({
      threadId: id,
      provider: shared.provider,
      turnCount: 1,
      replyText: () => `Ready for ${id}`,
    });
    await page.route(`**/api/conversations/${id}`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: {
              success: true,
              data: { id, ...shared, currentSessionId: id, title: title(id) },
            },
          })
        : rejectUnexpectedFixtureRequest(route),
    );
    await page.route(`**/api/orchestration/sessions/${id}`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: { success: true, data: { session, events: turns.flat() } },
          })
        : rejectUnexpectedFixtureRequest(route),
    );
    await mockRuntimeConversation(page, {
      ...shared,
      id,
      title: title(id),
      canContinue: true,
      turns: () => turns,
    });
  }
  await page.route(/\/agents\/station\/conversations(?:\?.*)?$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            success: true,
            data: chats.map((chat) => ({
              id: chat.conversationId,
              title: chat.title,
              agentSlug: chat.agentSlug,
              updatedAt: '2026-07-19T10:05:00Z',
            })),
          },
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  // Start the reader assertion only after the fixture delivers its history.
  const [history] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
        `/api/orchestration/conversations/${replayThreads[0]}/event-window`,
    ),
    page.goto(`/?dock=open&maximize=true&chat=${replayThreads[0]}`),
  ]);
  expect(history.ok()).toBe(true);
  expect(await history.finished()).toBeNull();
  const log = page.getByRole('log', { name: 'Conversation transcript' });
  await expect(log).toContainText('Ready for replay-1');
  await waitForMockOrchestrationSse(page);
  await emitMockOrchestrationEvent(page, 'orchestration:caughtUp', {});
  for (const threadId of replayThreads) {
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        method: 'turn.started',
        threadId,
        turnId: `live-${threadId}`,
        prompt: title(threadId),
        provider: 'codex',
        createdAt: new Date().toISOString(),
      },
    });
  }
  await expect(log).toContainText(title(replayThreads[0]));
  return log;
}

export async function profileFiveStreams(page: Page, info: TestInfo) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const log = await seedReplay(page);
  await closeRunSetup(page);
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill(prefix);
  await input.focus();
  const keys = await input.evaluateHandle((el) => {
    const times: number[] = [];
    el.addEventListener('keydown', (event) => {
      if (
        event.isTrusted &&
        event instanceof KeyboardEvent &&
        event.key === 'x'
      )
        times.push(performance.timeOrigin + event.timeStamp);
    });
    return times;
  });
  // The header's Details chip is the last of the chat's chrome to mount.
  await expect(
    page.getByRole('button', { name: /^Details(?: — |$)/ }),
  ).toBeVisible();
  await expect
    .poll(() =>
      input.evaluate(async (el) => {
        await document.fonts.ready;
        const start = el.getBoundingClientRect();
        for (let frame = 0; frame < 5; frame++) {
          await new Promise(requestAnimationFrame);
          const now = el.getBoundingClientRect();
          if (
            start.width !== now.width ||
            start.x !== now.x ||
            start.y !== now.y ||
            start.height !== now.height
          )
            return false;
        }
        return true;
      }),
    )
    .toBe(true);
  const box = await input.boundingBox();
  if (!box) throw new Error('Missing draft');
  // Decode after CPU and heap sampling. Never retain a recording on disk.
  const windows: Frame[][] = [];
  let pending: Frame[] = [];
  const captureLimit = 192 * 1024 * 1024;
  let retainedBytes = 0;
  let pendingBytes = 0;
  let captureError: unknown;
  function finishKey(start: number) {
    if (captureError) throw captureError;
    const window = keyFrames(pending, start);
    windows.push(window);
    for (const frame of window) retainedBytes += frame.data.length;
    // Keep a prior frame even if the next key lands on a frame boundary.
    pending = pending.slice(-2);
    pendingBytes = pending.reduce(
      (total, frame) => total + frame.data.length,
      0,
    );
  }
  const client = await page.context().newCDPSession(page);
  client.on('Page.screencastFrame', ({ metadata, data, sessionId }) => {
    void client
      .send('Page.screencastFrameAck', { sessionId })
      .catch((error: unknown) => {
        captureError = error;
      });
    if (!metadata.timestamp) {
      captureError = new Error('Missing screencast timestamp');
      return;
    }
    pendingBytes += data.length;
    if (retainedBytes + pendingBytes > captureLimit) {
      captureError = new Error('Composer captures exceeded 192 MiB');
      return;
    }
    pending.push({ time: metadata.timestamp * 1000, data });
  });
  const workload = { streams: replayThreads.length, probes, rounds: 0 };
  let times: number[] = [];
  try {
    await client.send('Page.startScreencast', { format: 'png' });
    await expect.poll(() => pending.length).toBeGreaterThan(0);
    await profileJourney(
      page,
      info,
      'five-stream-typing',
      workload,
      async () => {
        for (let i = 0; i < probes; i++) {
          const interval = 200 + ((i * 37) % 101);
          for (let batch = 0; batch < 4; batch++) {
            const started = performance.now();
            const round = ++workload.rounds;
            await Promise.all(
              replayThreads.map((threadId) =>
                emitMockOrchestrationEvent(page, 'orchestration:event', {
                  event: {
                    method: 'content.text-delta',
                    threadId,
                    turnId: `live-${threadId}`,
                    itemId: threadId,
                    provider: 'codex',
                    createdAt: new Date().toISOString(),
                    delta: `${threadId}.${round} `,
                  },
                }),
              ),
            );
            if (round === 1) await expect(log).toContainText('replay-1.1');
            if (batch === 1) {
              if (i > 0)
                finishKey(await keys.evaluate((list, n) => list[n], i - 1));
              await page.keyboard.press('x');
            }
            await pause(
              Math.max(0, interval / 4 - (performance.now() - started)),
            );
          }
        }
        await expect(input).toHaveValue(prefix + 'x'.repeat(probes));
        times = await keys.jsonValue();
        expect(times).toHaveLength(probes);
        expect(await input.boundingBox()).toEqual(box);
        await client.send('Page.stopScreencast');
        finishKey(times[probes - 1]);
      },
      () => {
        if (captureError) throw captureError;
        return echoTimes(times, windows, box);
      },
    );
  } finally {
    await client.detach();
    await keys.dispose();
  }

  for (const threadId of replayThreads) {
    if (threadId !== replayThreads[0]) {
      await page
        .getByRole('complementary', { name: 'Chats', exact: true })
        .getByRole('button', { name: new RegExp(`^${title(threadId)} `) })
        .click();
    }
    await expect(log).toContainText(
      Array.from(
        { length: workload.rounds },
        (_, i) => `${threadId}.${i + 1}`,
      ).join(' '),
    );
  }
}
