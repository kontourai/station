import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { expect, type Page, type TestInfo } from '@playwright/test';
import type { SessionTape } from '../src-ui/src/hooks/orchestration/replay/tape';
import {
  chatReplayScenarios,
  liveWorkReplayTape,
  longHistoryReplayTape,
  multiTurnReplayTape,
  partialHistoryReplayTape,
} from './fixtures/chat-replay-scenarios';
import { seedMobileTaskSwitcher } from './helpers/chat-shell-fixture';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { inspectReplayStep } from './helpers/replay-inspector';

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});
// Replay needs the account-scoped developer opt-in and declares its idle shell reads.
async function seedReplayShell(page: Page) {
  await seedMobileTaskSwitcher(page);
  await page.route('**/api/me/preferences*', async (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    await route.fulfill(
      json({
        success: true,
        data: {
          schemaVersion: 1,
          revision: 'replay-fixture',
          values: { developerToolsEnabled: true },
        },
      }),
    );
  });
  await page.route(
    '**/api/orchestration/sessions/conv-running/worktree-settlement',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({
              success: true,
              data: { settlement: null, worktree: null },
            }),
          )
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    '**/api/orchestration/session-reads/conv-running/turn-directory*',
    (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() !== 'GET' || url.searchParams.has('cursor'))
        return rejectUnexpectedFixtureRequest(route);
      return route.fulfill({
        ...json({ success: false, error: 'Session not found' }),
        status: 404,
      });
    },
  );
  await page.route(
    /\/api\/(?:orchestration\/agent-schedule\/conv-running|orchestration\/sessions\/(?:conv-running|conv-review|delegated-review)\/event-window|projects\/default\/chat-defaults|terminal\/runs)(?:\?.*)?$/,
    async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/chat-defaults'))
        return route.fulfill({
          status: 404,
          json: {
            success: false,
            error: 'No Project defaults in replay fixture',
          },
        });
      const data = path.endsWith('/event-window')
        ? {
            protocolVersion: 1,
            session: { model: 'model-selected' },
            events: [],
            nextSequence: 0,
            hasMore: false,
          }
        : path.endsWith('/terminal/runs')
          ? { runs: [] }
          : { wakeUps: [], jobProposals: [], jobs: [] };
      await route.fulfill(json({ success: true, data }));
    },
  );
}
test.use({ video: 'on' });
test('replay correlates each event with the real mobile transcript and a screenshot', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedReplayShell(page);
  await page.addInitScript(() => {
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify({ version: 2, values: { developerToolsEnabled: true } }),
    );
  });
  const base = {
    provider: 'codex',
    threadId: 'conv-running',
    turnId: 'replay-turn',
    createdAt: '2026-09-12T00:00:00.000Z',
  } as const;
  const events = [
    {
      ...base,
      eventId: 'replay-start',
      method: 'turn.started',
      prompt: 'Show the replayed question.',
    },
    {
      ...base,
      eventId: 'replay-text',
      method: 'content.text-delta',
      itemId: 'text-1',
      delta: 'Replayed answer.',
    },
    {
      ...base,
      eventId: 'replay-tool',
      method: 'tool.started',
      itemId: 'tool-1',
      toolCallId: 'tool-1',
      toolName: 'read_file',
      arguments: { path: 'fixture.txt' },
    },
    {
      ...base,
      eventId: 'replay-result',
      method: 'tool.completed',
      itemId: 'tool-1',
      toolCallId: 'tool-1',
      toolName: 'read_file',
      output: 'Recorded tool output',
      status: 'success',
    },
    {
      ...base,
      eventId: 'replay-done',
      method: 'turn.completed',
      outputText: 'Replayed answer.',
      finishReason: 'stop',
    },
  ] satisfies CanonicalRuntimeEvent[];
  await page.route(
    /\/api\/orchestration\/sessions\/(?:conv-running|chat-running)\/event-page(?:\?.*)?$/,
    (route) => {
      const url = new URL(route.request().url());
      const after = Number(url.searchParams.get('afterSequence') ?? 0);
      const threadId = decodeURIComponent(url.pathname.split('/').at(-2)!);
      const delivered = events.slice(after, after + 2).map((event, index) => ({
        sequence: after + index + 1,
        event: { ...event, threadId },
      }));
      return route.fulfill(
        json({
          success: true,
          data: {
            session: { model: 'model-selected' },
            events: delivered,
            nextSequence: after + delivered.length,
            hasMore: after + delivered.length < events.length,
          },
        }),
      );
    },
  );
  await page.goto('/?dock=open&maximize=true&chat=conv-running');
  // Step through is a row of the phone's chat actions now that the Chat
  // settings panel is retired.
  await page.getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page
    .getByRole('menuitem', { name: 'Step through this chat', exact: true })
    .click();
  await expect(page.getByTestId('replay-transport')).toBeVisible();
  await expect(page.getByTestId('replay-transport')).toContainText('0 / 5');
  for (let index = 0; index < events.length; index += 1) {
    const observation = await inspectReplayStep(page, testInfo);
    expect(observation.cursor.index).toBe(index);
    expect(observation.cursor.eventId).toBe(events[index].eventId);
    expect(observation.issues).toEqual([]);
    expect(observation.performance?.render?.mountedRows).toBeGreaterThan(0);
    expect(observation.renderedControls).toBeDefined();
  }
  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  await expect(transcript).toContainText('Show the replayed question.');
  await expect(transcript).toContainText('Replayed answer.');
  await expect(transcript.locator('[data-chat-role="assistant"]')).toHaveCount(
    1,
  );
  await expect(page.getByTestId('replay-transport')).toContainText('5 / 5');
  await page.getByText('Replay controls · 5 / 5', { exact: true }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByTestId('replay-transport')).toContainText('4 / 5');
});

async function openReplayScenario(
  page: Page,
  tape: SessionTape,
  viewport = { width: 390, height: 844 },
) {
  await page.setViewportSize(viewport);
  await seedReplayShell(page);
  await page.addInitScript(() =>
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify({ version: 2, values: { developerToolsEnabled: true } }),
    ),
  );
  // Replay import moved with event capture to Developer › Logs when the
  // Chat settings panel was retired. The page also lists the server's logs.
  await page.route('**/api/diagnostics/logs**', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            entries: [],
            truncated: false,
            scannedFiles: 0,
            unreadableFiles: 0,
            oldestScannedDay: null,
            skippedMalformedLines: 0,
            scanBudgetExhausted: false,
          },
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.goto('/developer/logs');
  await page.getByLabel('Import replay file').setInputFiles({
    name: 'scenario.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(tape)),
  });
  await expect(page.getByTestId('replay-transport')).toBeVisible();
}

test.describe('replay state coverage', () => {
  for (const scenario of chatReplayScenarios) {
    test(scenario.name, async ({ page }, testInfo) => {
      await openReplayScenario(page, scenario.tape);
      let observation:
        | Awaited<ReturnType<typeof inspectReplayStep>>
        | undefined;
      for (const _frame of scenario.tape.frames ?? [])
        observation = await inspectReplayStep(page, testInfo);
      const transcript = page.getByRole('log', {
        name: 'Conversation transcript',
      });
      await expect(transcript).toContainText(scenario.text);
      expect(observation?.streaming.present).toBe(scenario.streaming);
      expect(observation?.performance?.render?.mountedRows).toBeLessThan(80);
      if ('timer' in scenario)
        await expect(transcript.locator('.elapsed-wait')).toContainText(
          scenario.timer!,
        );
      if ('tools' in scenario) {
        expect(observation?.streaming.toolCallCount).toBe(scenario.tools);
        // The summary names the active inventory; up to two calls have rows.
        await expect(transcript.locator('.tool-call-batch__label')).toHaveText(
          `${scenario.tools} file reads · ${scenario.tools} running`,
        );
        await expect(
          transcript.locator(
            '.tool-call-batch__slot[data-open="true"] .tool-call__label--active',
          ),
        ).toHaveCount(Math.min(scenario.tools!, 2));
        await expect(transcript.locator('.streaming-activity')).toHaveCount(1);
        await expect(transcript.locator('.streaming-activity')).toContainText(
          'Working for 1m 5s',
        );
      }
      if (scenario.name === 'partial answer still running') {
        await expect(transcript.locator('.streaming-activity')).toHaveCount(1);
        await expect(transcript.locator('.streaming-activity')).toContainText(
          'Working for 42s',
        );
      }
      expect(
        await transcript.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      ).toBe(true);
      if ('connection' in scenario) {
        await expect(page.locator('[data-chat-stream-status]')).toContainText(
          scenario.connection!,
        );
        await expect(transcript.locator('.streaming-activity')).toHaveCount(0);
      }
      if (scenario.name === 'provider error after partial text')
        await expect(transcript).toContainText('The first check completed.');
      if (scenario.name === 'waiting before content') {
        const motion = await transcript
          .locator('.loading-dots-inline > span')
          .first()
          .evaluate(async (node) => {
            const samples: number[] = [];
            for (let frame = 0; frame < 75; frame++) {
              await new Promise<void>((resolve) =>
                requestAnimationFrame(() => resolve()),
              );
              samples.push(Number(getComputedStyle(node).opacity));
            }
            return {
              name: getComputedStyle(node).animationName,
              minimum: Math.min(...samples),
              maximum: Math.max(...samples),
            };
          });
        expect(motion.name).not.toBe('none');
        expect(motion.maximum - motion.minimum).toBeGreaterThan(0.1);
        const video = page.video();
        await page.close();
        if (!video)
          throw new Error('The loading-state recording was not created.');
        await video.saveAs(testInfo.outputPath('loading-state.webm'));
        const directory = process.env.STATION_REPLAY_EVIDENCE_DIR;
        if (directory) {
          await mkdir(directory, { recursive: true });
          await copyFile(
            testInfo.outputPath('loading-state.webm'),
            join(directory, 'loading-state.webm'),
          );
        }
      }
    });
  }

  test('multiple turns retain separate questions and answers', async ({
    page,
  }, testInfo) => {
    const tape = multiTurnReplayTape();
    await openReplayScenario(page, tape);
    for (const _frame of tape.frames ?? [])
      await inspectReplayStep(page, testInfo);
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await expect(transcript.locator('[data-chat-role="user"]')).toHaveCount(8);
    expect(
      await transcript
        .locator('[data-chat-role]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute('data-chat-role')),
        ),
    ).toEqual(Array.from({ length: 8 }, () => ['user', 'assistant']).flat());
    await expect(
      transcript.locator('[data-chat-role="assistant"]'),
    ).toHaveCount(8);
    await expect(transcript).toContainText(
      'Answer 8 remains associated with its own question.',
    );
  });

  test('partial 150-event history cannot replace the completed reply', async ({
    page,
  }, testInfo) => {
    const tape = partialHistoryReplayTape();
    await openReplayScenario(page, tape);
    for (const _frame of tape.frames ?? [])
      await inspectReplayStep(page, testInfo);
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await expect(transcript).toContainText(
      'The full answer survived completion and the incomplete history refresh.',
    );
    await expect(
      transcript.locator('[data-chat-role="assistant"]'),
    ).toHaveCount(1);
    await expect(page.getByTestId('chat-dock-history-elided')).toHaveCount(0);
  });

  test('ten-thousand-turn history stays virtualized while recorded pages load', async ({
    page,
  }, testInfo) => {
    const tape = longHistoryReplayTape();
    await openReplayScenario(page, tape);
    for (const _frame of tape.frames ?? [])
      await inspectReplayStep(page, testInfo);
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await expect(
      transcript.locator('[data-transcript-row-count]'),
    ).toHaveAttribute('data-transcript-row-count', '180');
    expect(
      await transcript.locator('[data-transcript-row]').count(),
    ).toBeLessThan(80);
    await transcript.hover();
    await page.mouse.wheel(0, -600);
    await expect(
      page.getByRole('button', { name: 'Scroll to bottom' }),
    ).toBeVisible();
  });

  test('stepping while reading earlier turns preserves the visible anchor', async ({
    page,
  }, testInfo) => {
    const tape = multiTurnReplayTape(25);
    await openReplayScenario(page, tape);
    await page.evaluate(async () => {
      await (
        window as unknown as {
          __stationReplay: { seek(index: number): Promise<unknown> };
        }
      ).__stationReplay.seek(70);
    });
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await transcript.hover();
    await page.mouse.wheel(0, -400);
    await testInfo.attach('scroll-geometry', {
      contentType: 'application/json',
      body: JSON.stringify(
        await transcript.evaluate((container) => ({
          top: container.scrollTop,
          viewport: container.getBoundingClientRect().toJSON(),
          spacer: container
            .querySelector('[data-transcript-row-count]')
            ?.getBoundingClientRect()
            .toJSON(),
          rows: [
            ...container.querySelectorAll<HTMLElement>('[data-transcript-row]'),
          ].map((node) => ({
            index: node.dataset.index,
            transform: node.style.transform,
            rect: node.getBoundingClientRect().toJSON(),
          })),
        })),
      ),
    });
    await expect(
      page.getByRole('button', { name: 'Scroll to bottom' }),
    ).toBeVisible();
    await expect
      .poll(() =>
        transcript.evaluate((container) => {
          const bounds = container.getBoundingClientRect();
          return [
            ...container.querySelectorAll('[data-chat-message-key]'),
          ].filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.bottom > bounds.top && rect.top < bounds.bottom;
          }).length;
        }),
      )
      .toBeGreaterThan(0);
    const observation = await inspectReplayStep(page, testInfo);
    expect(observation.scroll?.atBottom).toBe(false);
    expect(observation.issues).toEqual([]);
    expect(observation.scroll?.visibleAnchors?.length).toBeGreaterThan(0);
  });

  for (const theme of ['light', 'dark']) {
    test(`loading state honors reduced motion in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openReplayScenario(
        page,
        chatReplayScenarios.find(
          (scenario) => scenario.name === 'waiting before content',
        )!.tape,
      );
      await page.evaluate(
        (theme) => document.documentElement.setAttribute('data-theme', theme),
        theme,
      );
      for (const _frame of chatReplayScenarios.find(
        (scenario) => scenario.name === 'waiting before content',
      )!.tape.frames ?? [])
        await inspectReplayStep(page, testInfo);
      const durations = await page
        .locator('.loading-dots-inline > span')
        .evaluateAll((nodes) =>
          nodes.map((node) =>
            Number.parseFloat(getComputedStyle(node).animationDuration),
          ),
        );
      expect(durations.length).toBe(3);
      expect(durations.every((duration) => duration <= 0.01)).toBe(true);
      await expect(page.locator('.elapsed-wait')).toContainText('28s');
    });
  }
});

test('measures seeking a 20000-event tape in the mounted transcript', async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const base = {
    provider: 'codex' as const,
    threadId: 'large-replay',
    turnId: 'large-turn',
    itemId: 'tool',
    createdAt: '2026-09-12T00:00:00Z',
  };
  const events: CanonicalRuntimeEvent[] = [
    {
      ...base,
      eventId: 'large-start',
      method: 'turn.started',
      prompt: 'Inspect a large captured turn.',
    },
    {
      ...base,
      eventId: 'large-tool',
      method: 'tool.started',
      toolCallId: 'tool',
      toolName: 'read_file',
      arguments: { path: 'fixture.txt' },
    },
    ...Array.from(
      { length: 19_996 },
      (_, index): CanonicalRuntimeEvent => ({
        ...base,
        eventId: `large-progress-${index}`,
        method: 'tool.progress',
        toolCallId: 'tool',
        message: `Reading fragment ${index}`,
      }),
    ),
    {
      ...base,
      eventId: 'large-result',
      method: 'tool.completed',
      toolCallId: 'tool',
      toolName: 'read_file',
      status: 'success',
      output: 'Read complete.',
    },
    {
      ...base,
      eventId: 'large-done',
      method: 'turn.completed',
      finishReason: 'stop',
      outputText: 'Large replay completed.',
    },
  ];
  await openReplayScenario(page, {
    kind: 'station.session-tape',
    schemaVersion: 1,
    recordedAt: base.createdAt,
    source: { threadId: base.threadId, agentSlug: 'codex' },
    coverage: 'server-events',
    events,
  });
  const observation = await page.evaluate(async () => {
    const replay = (
      window as unknown as {
        __stationReplay: {
          seek(
            index: number,
          ): Promise<
            import('../src-ui/src/hooks/orchestration/replay/observation-types').ReplayObservation
          >;
        };
      }
    ).__stationReplay;
    return replay.seek(19_999);
  });
  expect(observation.cursor.index).toBe(19_999);
  expect(observation.issues).toEqual([]);
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('Large replay completed.');
  expect(observation.performance?.render?.mountedRows).toBeLessThan(80);
  const evidenceDirectory = process.env.STATION_REPLAY_EVIDENCE_DIR;
  if (evidenceDirectory) {
    await mkdir(evidenceDirectory, { recursive: true });
    await writeFile(
      join(evidenceDirectory, 'large-replay-measurement.json'),
      JSON.stringify(
        { frames: events.length, performance: observation.performance },
        null,
        2,
      ),
    );
  }
  await testInfo.attach('large-replay-measurement', {
    body: JSON.stringify(
      {
        frames: events.length,
        performance: observation.performance,
        build: await page
          .locator('meta[name="station-build-commit"]')
          .getAttribute('content'),
      },
      null,
      2,
    ),
    contentType: 'application/json',
  });
});

/**
 * What a reader sees jump while one turn streams. Growth at the live edge is
 * expected: the answer lengthens and the status line below it moves down. A
 * jump is anything that shrinks what is already on screen (each block of the
 * row compared with the block in its place a frame earlier, so a collapse is
 * caught even when new text below hides it in the row's height), or the
 * answer's first line moving within the row, including when the turn
 * settles and the streaming row is replaced.
 */
async function measureLiveWork(
  page: Page,
  testInfo: TestInfo,
  tape: SessionTape,
  answerStart: string,
) {
  type Sample = {
    blocks: Array<{ name: string; height: number }>;
    answerTop?: number;
    openSteps: number;
  };
  const frames: Array<{
    index: number;
    method?: string;
    collapse: number;
    answerMoved: number;
    openSteps: number;
    shape: string;
  }> = [];
  let previous: Sample | undefined;
  for (const _frame of tape.frames ?? []) {
    const observation = await inspectReplayStep(page, testInfo);
    // Let disclosure transitions finish before sampling.
    await page.evaluate(
      () => new Promise<void>((resolve) => setTimeout(resolve, 500)),
    );
    const sample: Sample = await page.evaluate((answerStart) => {
      const rows = document.querySelectorAll(
        '[role="log"] .streaming-message, [role="log"] [data-chat-role="assistant"]',
      );
      const row = rows[rows.length - 1];
      const message = row?.querySelector('.message.assistant');
      const top = row?.getBoundingClientRect().top ?? 0;
      const answer = [...(message?.querySelectorAll('p') ?? [])].find((node) =>
        node.textContent?.trimStart().startsWith(answerStart),
      );
      return {
        blocks: [...(message?.children ?? [])]
          .filter((block) => !block.matches('.streaming-activity'))
          .map((block) => ({
            name:
              block.className.toString().split(' ')[0] ||
              block.tagName.toLowerCase(),
            height: block.getBoundingClientRect().height,
          })),
        openSteps:
          message?.querySelectorAll('.reasoning-section__body').length ?? 0,
        answerTop: answer
          ? answer.getBoundingClientRect().top - top
          : undefined,
      };
    }, answerStart);
    const settled = observation.cursor.method === 'turn.completed';
    const collapse =
      previous && !settled
        ? sample.blocks.reduce(
            (sum, block, index) =>
              sum +
              Math.max(
                0,
                (previous!.blocks[index]?.height ?? 0) - block.height,
              ),
            0,
          )
        : 0;
    const answerMoved =
      previous?.answerTop !== undefined && sample.answerTop !== undefined
        ? Math.abs(sample.answerTop - previous.answerTop)
        : 0;
    frames.push({
      index: observation.cursor.index,
      method: observation.cursor.method,
      collapse: Math.round(collapse),
      answerMoved: Math.round(answerMoved),
      openSteps: sample.openSteps,
      shape: `${sample.blocks
        .map((block) => `${block.name}(${Math.round(block.height)})`)
        .join(
          ' ',
        )}${sample.answerTop === undefined ? '' : ` answer@${Math.round(sample.answerTop)}`}`,
    });
    previous = sample;
  }
  const live = frames.slice(0, -1);
  const settle = frames.at(-1)!;
  const summary = {
    frames: frames.length,
    liveCollapses: live.filter((frame) => frame.collapse > 1).length,
    liveCollapsePx: live.reduce((sum, frame) => sum + frame.collapse, 0),
    liveAnswerMovedPx: live.reduce((sum, frame) => sum + frame.answerMoved, 0),
    settleAnswerMovedPx: settle.answerMoved,
  };
  await testInfo.attach('live-work-geometry', {
    contentType: 'application/json',
    body: JSON.stringify({ summary, frames }, null, 2),
  });
  console.log(
    `live-work ${testInfo.title}: ${JSON.stringify(summary)}\n${frames
      .map(
        (frame) =>
          `  ${frame.index} ${frame.method}${frame.collapse > 1 ? ` COLLAPSE=${frame.collapse}` : ''}${frame.answerMoved > 1 ? ` ANSWER-MOVED=${frame.answerMoved}` : ''} | ${frame.shape}`,
      )
      .join('\n')}`,
  );
  return { summary, frames };
}

test.describe('live work keeps its shape while a turn streams', () => {
  for (const viewport of [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ])
    for (const tools of [true, false])
      test(`${viewport.name}, ${tools ? 'reasoning between tool calls' : 'reasoning then answer'}`, async ({
        page,
      }, testInfo) => {
        const tape = liveWorkReplayTape({ tools });
        await openReplayScenario(page, tape, viewport);
        const { summary, frames } = await measureLiveWork(
          page,
          testInfo,
          tape,
          'The adapter passes',
        );
        await expect(
          page.getByRole('log', { name: 'Conversation transcript' }),
        ).toContainText('nothing to change on the server');
        expect(summary.frames).toBe(tape.frames?.length);
        // No step opens itself to stream, so none can collapse under the reader.
        expect(frames.filter((frame) => frame.openSteps > 0)).toEqual([]);
        // A call starting or finishing never shrinks the row: the last call
        // keeps its line until the next one takes it.
        expect(
          frames.filter(
            (frame) => frame.method?.startsWith('tool.') && frame.collapse > 1,
          ),
        ).toEqual([]);
        // The answer's first line never moves, while streaming or on settle.
        expect(summary.liveAnswerMovedPx).toBe(0);
        expect(summary.settleAnswerMovedPx).toBe(0);
      });
});
