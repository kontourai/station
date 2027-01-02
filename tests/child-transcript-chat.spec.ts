import { agentId, engineId } from '@kontourai/station-contracts/agent-identity';
import type {
  ChildWorkItem,
  ChildWorkTranscriptEntry,
} from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { expect } from '@playwright/test';
import { buildLongSessionTurns } from './fixtures/long-session';
import { contrastRatio } from './helpers/color-contrast';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  installMockOrchestrationEventWindow,
  installMockOrchestrationSse,
  seedActiveChats,
  seedOrchestrationRoutes,
} from './helpers/orchestration';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';
import { mockShellRecoveryStatus } from './helpers/station-shell-fixtures';

const parent = 'conv-running';
const parentTitle =
  'Parent chat with a long title that must truncate without clipping navigation';
const child: ChildWorkItem = {
  producer: 'engine-subagent',
  reporterThreadId: parent,
  childId: 'child-review',
  status: 'completed',
  title: 'Review files',
  transcript: { kind: 'codex-thread', threadId: 'child-review' },
  result: { summary: 'Files reviewed', source: 'child-message' },
};

// The Claude reader's shape: the prompt, then one message per call and per
// result, keyed by the engine's call id; a legacy unkeyed empty result last.
const childEntries: ChildWorkTranscriptEntry[] = [
  { kind: 'text', message: 0, role: 'user', text: 'Read the child files' },
  {
    kind: 'tool-call',
    message: 1,
    toolCallId: 'toolu_01',
    name: 'Grep',
    input: JSON.stringify({
      pattern: 'projectRuntimeEvents',
      path: 'src-server',
    }),
  },
  {
    kind: 'tool-result',
    message: 2,
    toolCallId: 'toolu_01',
    text: 'src-server/runtime/events.ts',
  },
  {
    kind: 'tool-call',
    message: 3,
    toolCallId: 'toolu_02',
    name: 'Read',
    input: JSON.stringify({ file_path: 'src-server/runtime/events.ts' }),
  },
  {
    kind: 'tool-result',
    message: 4,
    toolCallId: 'toolu_02',
    text: 'export function readEvents() {}',
  },
  {
    kind: 'text',
    message: 5,
    role: 'assistant',
    text: '## Child review\n\nThe files are ready.',
  },
  { kind: 'tool-result', message: 6, text: '' },
];
/** An earlier session of the parent's conversation (before a restart). */
const earlier = 'conv-running-earlier';
async function seed(
  page: import('@playwright/test').Page,
  {
    includeTool = false,
    sessionListHeld,
  }: { includeTool?: boolean; sessionListHeld?: Promise<void> } = {},
) {
  await seedOrchestrationRoutes(page);
  await mockShellRecoveryStatus(page);
  await seedActiveChats(page, [
    {
      sessionId: parent,
      conversationId: parent,
      title: parentTitle,
      agentSlug: 'dev-agent',
      provider: 'codex',
      model: 'model-selected',
      orchestrationSessionStarted: true,
      ephemeralMessages: [],
      inputHistory: [],
    },
  ]);
  await installMockOrchestrationSse(page);
  const turns = buildLongSessionTurns({
    threadId: parent,
    provider: 'codex',
    turnCount: 1,
    replyText: () => 'Parent answer with a child review.',
  });
  turns[0]!.splice(1, 0, {
    eventId: 'child-updated',
    provider: 'codex',
    threadId: parent,
    turnId: 'turn-0',
    createdAt: '2026-07-19T10:00:01Z',
    method: 'child-work.updated',
    delta: { kind: 'upsert', item: child },
  });
  if (includeTool) {
    const tool = {
      provider: 'codex',
      threadId: parent,
      turnId: 'turn-0',
      itemId: 'read-parent',
      toolCallId: 'read-parent',
      toolName: 'Read',
    };
    turns[0]!.splice(
      1,
      0,
      {
        ...tool,
        eventId: 'read-parent-started',
        method: 'tool.started',
        createdAt: '2026-07-19T10:00:00.100Z',
        arguments: { file_path: 'guide.md' },
      },
      {
        ...tool,
        eventId: 'read-parent-completed',
        method: 'tool.completed',
        createdAt: '2026-07-19T10:00:00.200Z',
        status: 'success',
        output: 'The parent file is readable.',
      },
    );
  }
  await installMockOrchestrationEventWindow(page, 'codex', {
    [parent]: turns.flat(),
  });
  await mockRuntimeConversation(page, {
    id: parent,
    title: parentTitle,
    agentSlug: 'dev-agent',
    provider: 'codex',
    model: 'model-selected',
    canContinue: true,
    turns: () => turns,
  });
  const session: OrchestrationSessionSummary = {
    threadId: parent,
    conversationId: parent,
    provider: engineId('codex'),
    assignedAgentSlug: agentId('dev-agent'),
    displayTitle: parentTitle,
    controlMode: 'station-owned',
    answerability: { answerable: true },
    status: 'ready',
    lifecycleState: 'idle',
    createdAt: '2026-07-19T10:00:00Z',
    updatedAt: '2026-07-19T10:05:00Z',
    isLoaded: true,
    isPersisted: true,
    eventCount: 3,
  };
  const earlierSession: OrchestrationSessionSummary = {
    ...session,
    threadId: earlier,
    createdAt: '2026-07-19T09:00:00Z',
    updatedAt: '2026-07-19T09:30:00Z',
  };
  await page.route(
    '**/api/orchestration/sessions/read-model',
    async (route) => {
      await sessionListHeld;
      await route.fulfill({
        json: { success: true, data: [session, earlierSession] },
      });
    },
  );
  await page.route(`**/api/orchestration/sessions/${parent}`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: { success: true, data: { session, events: [] } },
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  // The child's transcript as the server pages it: a tail read names where
  // its messages start and end, and a read from a cursor returns only what
  // follows (nothing, once the child has settled).
  for (const reporter of [parent, earlier])
    await page.route(
      `**/api/orchestration/sessions/${reporter}/child-work/child-review/transcript**`,
      (route) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        const query = new URL(route.request().url()).searchParams;
        const end = 7;
        const limit = Number(query.get('limit') ?? 30);
        const offset =
          query.get('tail') === '1'
            ? Math.max(0, end - limit)
            : Number(query.get('offset') ?? 0);
        const last = Math.min(end, offset + limit);
        return route.fulfill({
          json: {
            success: true,
            data: {
              entries: childEntries.filter(
                (entry) => entry.message >= offset && entry.message < last,
              ),
              offset,
              endOffset: Math.max(offset, last),
            },
          },
        });
      },
    );
  for (const reporter of [parent, earlier])
    await page.route(
      `**/api/orchestration/sessions/${reporter}/child-work/child-review/instructions**`,
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({ json: { success: true, data: { entries: [] } } })
          : rejectUnexpectedFixtureRequest(route),
    );
}
for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`a service-worker notification-message handoff opens a child over the mounted mobile Inbox with motion ${reducedMotion}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion });
    await page.addInitScript(() => {
      const worker = navigator.serviceWorker;
      const startMessages = worker.startMessages;
      worker.startMessages = function () {
        performance.mark('push-listener-ready');
        return startMessages.call(this);
      };
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        const animation = animate.call(this, keyframes, options);
        const reader = this.querySelector(
          '.child-chat-pane__reader:not([hidden])',
        );
        if (
          reader?.querySelector(
            '[role="status"][aria-label="Reading subagent"], [data-message-role="assistant"]',
          ) &&
          reader.getBoundingClientRect().width > 0
        ) {
          const initialLeft = reader.getBoundingClientRect().left;
          performance.mark('child-reader-transition');
          void animation.finished.then(
            () =>
              performance.mark('child-reader-transition-complete', {
                detail: initialLeft - reader.getBoundingClientRect().left,
              }),
            () => performance.mark('child-reader-transition-cancelled'),
          );
        }
        return animation;
      };
    });
    await seed(page);
    await page.goto(
      `/?dock=open&maximize=true&chat=${parent}&surface=chat&session=${parent}&child=child-review&childTitle=Review+files`,
    );
    await expect(
      page.getByRole('heading', { name: 'Child review' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Back to parent chat' }).click();
    const composer = page.locator('textarea[placeholder*="Write a message"]');
    await expect(composer).toBeVisible();
    await composer.fill('Keep the parent draft');
    const retainedComposer = await composer.elementHandle();
    await page.getByRole('button', { name: 'Chats', exact: true }).click();
    const inbox = page.getByRole('region', { name: 'Chats', exact: true });
    await expect(inbox).toBeVisible();
    await inbox.evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      ),
    );
    await page.waitForFunction(
      () => performance.getEntriesByName('push-listener-ready').length > 0,
    );
    const acknowledged = await page.evaluate(async (threadId) => {
      performance.clearMarks('child-reader-transition');
      performance.clearMarks('child-reader-transition-complete');
      performance.clearMarks('child-reader-transition-cancelled');
      const channel = new MessageChannel();
      try {
        return await new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('The app did not acknowledge the push tap')),
            15_000,
          );
          channel.port1.onmessage = (event) => {
            clearTimeout(timeout);
            resolve(event.data);
          };
          navigator.serviceWorker.dispatchEvent(
            new MessageEvent('message', {
              data: {
                type: 'station-notification-open',
                url: new URL(
                  `/?dock=open&maximize=true&chat=${threadId}&surface=chat&session=${threadId}&child=child-review&childTitle=Review+files`,
                  location.origin,
                ).href,
              },
              ports: [channel.port2],
            }),
          );
        });
      } finally {
        channel.port1.close();
        channel.port2.close();
      }
    }, parent);
    expect(acknowledged).toEqual({ handled: true });
    await expect(inbox).toBeHidden({ timeout: 15_000 });
    await expect(
      page.getByRole('heading', { name: 'Child review' }),
    ).toBeVisible();
    if (reducedMotion === 'reduce') {
      expect(
        await page.evaluate(
          () => performance.getEntriesByName('child-reader-transition').length,
        ),
      ).toBe(0);
    } else {
      await expect
        .poll(() =>
          page.evaluate(() => {
            const completed = performance
              .getEntriesByName('child-reader-transition-complete')
              .at(-1);
            return completed instanceof PerformanceMark
              ? completed.detail
              : null;
          }),
        )
        .toBeGreaterThan(1);
    }
    await page.goBack();
    await expect(composer).toBeVisible();
    await expect(composer).toHaveValue('Keep the parent draft');
    expect(
      await retainedComposer!.evaluate((element) => element.isConnected),
    ).toBe(true);
  });
}

for (const viewport of [
  { width: 1440, height: 1000 },
  // A Coding-layout chat column of about 620px.
  { width: 1060, height: 900 },
  { width: 412, height: 915 },
  { width: 390, height: 844 },
]) {
  for (const theme of ['dark', 'light']) {
    test(`child chat and breadcrumb at ${viewport.width}px ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await seed(page);
      await page.route('**/api/me/preferences', (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({
              json: {
                success: true,
                data: { schemaVersion: 1, values: { theme } },
              },
            })
          : rejectUnexpectedFixtureRequest(route),
      );
      await page.addInitScript(
        (value) =>
          localStorage.setItem(
            'station-device-settings-v1',
            JSON.stringify({ version: 2, values: { theme: value } }),
          ),
        theme,
      );
      const childUrl = `/?dock=open&chat=${parent}&surface=chat&session=${parent}&child=child-review&childTitle=Review+files`;
      await page.goto(childUrl);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const log = page.getByRole('log', { name: 'Conversation transcript' });
      const trail = page.getByRole('navigation', { name: 'Chat breadcrumb' });
      // A cold first load mounts the dock's chunks before the child opens.
      await expect(trail).toContainText('Review files', { timeout: 15_000 });
      const childLog = page.getByRole('log', {
        name: 'Conversation transcript',
      });
      await expect(
        childLog.getByRole('heading', { name: 'Child review' }),
      ).toBeVisible();
      await expect(childLog).toContainText('Read the child files');
      // A result with no call on hand is a tool row, not the agent's prose:
      // the turn's tool rows fold into one summary that counts it.
      await expect(childLog).toContainText(
        'Read 1 file, ran 1 search, used 1 tool',
      );
      await expect(childLog.getByText('Text output unavailable.')).toBeHidden();
      // One reply row, not one card per tool call, and no paging buttons
      // at the foot of the transcript.
      await expect(
        childLog.locator('[data-message-role="assistant"]'),
      ).toHaveCount(1);
      await expect(
        childLog.getByRole('button', { name: 'Load more' }),
      ).toHaveCount(0);
      await expect(
        childLog.getByRole('button', { name: 'Refresh' }),
      ).toHaveCount(0);
      await expect(trail).not.toContainText('›');
      await page.screenshot({
        path: testInfo.outputPath(`child-chat-${viewport.width}-${theme}.png`),
      });
      // A phone bar names the child and goes back by ‹; a wider bar is one
      // trail whose parent crumb is the way back.
      const phone = viewport.width < 600;
      await expect(
        trail.getByRole('button', { name: 'Back to parent chat' }),
      ).toBeVisible({ visible: phone });
      await expect(
        trail.getByRole('button', { name: parentTitle, exact: true }),
      ).toBeVisible({ visible: !phone });
      // The parent's title yields first: the child's short title is shown
      // whole, not cut to an ellipsis.
      expect(
        await trail
          .locator('[aria-current="page"]')
          .evaluate((crumb) => crumb.scrollWidth <= crumb.clientWidth),
      ).toBe(true);
      for (const name of phone ? ['Back to parent chat'] : [parentTitle]) {
        const control = trail.getByRole('button', { name, exact: true });
        const box = (await control.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(
          await control.evaluate((button) => {
            const box = button.getBoundingClientRect();
            return button.contains(
              document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              ),
            );
          }),
        ).toBe(true);
        await control.click();
        await expect(trail).toHaveCount(0);
        await expect(log).toContainText('Parent answer with a child review.');
        // Back lands on the working chat, not a record reader of it.
        await expect(page.locator('.imported-conversation-pane')).toHaveCount(
          0,
        );
        if (name === 'Back to parent chat') {
          await page.goto(childUrl);
          await expect(
            page.getByRole('status', { name: 'Loading Station', exact: true }),
          ).toBeHidden({ timeout: 20_000 });
          await expect(trail).toContainText('Review files', {
            timeout: 15_000,
          });
        }
      }
    });
  }
}
test('tool success has readable contrast in active, parent and child chat cards', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page, { includeTool: true });
  await page.route('**/api/me/preferences', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            success: true,
            data: { schemaVersion: 1, values: { theme: 'light' } },
          },
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.addInitScript(() =>
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify({ version: 2, values: { theme: 'light' } }),
    ),
  );
  /**
   * The parent's one call is a card in the transcript ("Read guide.md"); the
   * child's several calls fold into one summary line that discloses their
   * details inline.
   */
  const successContrast = async ({ batched = false } = {}) => {
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    let cards = transcript;
    const batch = transcript.getByRole('button', {
      name: 'Read 1 file, ran 1 search, used 1 tool',
      exact: true,
    });
    if (batched) {
      await batch.click();
      await expect(batch).toHaveAttribute('aria-expanded', 'true');
      const controls = await batch.getAttribute('aria-controls');
      expect(controls).toBeTruthy();
      cards = transcript.locator(`[id="${controls}"]`);
    }
    const call = cards.locator('.tool-call').first();
    // A cold first load mounts the transcript's chunks before the card.
    await expect(call).toBeVisible({ timeout: 15_000 });
    const toggle = call.getByRole('button').first();
    if ((await toggle.getAttribute('aria-expanded')) === 'false')
      await toggle.click();
    const footer = call.locator('.tool-call__status-footer');
    await expect(footer).toContainText('Success');
    const ratio = await contrastRatio(footer);
    if (batched) {
      await batch.click();
      await expect(batch).toHaveAttribute('aria-expanded', 'false');
      await expect(cards).toBeHidden();
    }
    return ratio;
  };
  await page.goto(`/?dock=open&chat=${parent}`);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const activeContrast = await successContrast();

  await page.goto(
    `/?dock=open&chat=${parent}&surface=chat&session=${parent}&child=child-review&childTitle=Review+files`,
  );
  const trail = page.getByRole('navigation', { name: 'Chat breadcrumb' });
  await expect(trail).toContainText('Review files');
  const childContrast = await successContrast({ batched: true });
  await trail.getByRole('button', { name: parentTitle, exact: true }).click();
  await expect(trail).toBeHidden();
  const parentContrast = await successContrast();

  for (const [surface, ratio] of Object.entries({
    active: activeContrast,
    child: childContrast,
    parent: parentContrast,
  })) {
    expect
      .soft(ratio, `${surface} chat Success text contrast`)
      .toBeGreaterThanOrEqual(4.5);
  }
});

const earlierChildUrl = `/?dock=open&chat=${parent}&surface=chat&session=${earlier}&child=child-review&childTitle=Review+files`;
/** The child is open over the working chat, and its parent crumb returns there. */
async function expectChildOverWorkingChat(
  page: import('@playwright/test').Page,
) {
  const trail = page.getByRole('navigation', { name: 'Chat breadcrumb' });
  await expect(
    page
      .getByRole('log', { name: 'Conversation transcript' })
      .getByRole('heading', { name: 'Child review' }),
  ).toBeVisible({ timeout: 15_000 });
  await trail.getByRole('button', { name: parentTitle, exact: true }).click();
  await expect(trail).toHaveCount(0);
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('Parent answer with a child review.');
  await expect(page.locator('.imported-conversation-pane')).toHaveCount(0);
}

test('a child an earlier session of the working conversation reported opens over the working chat, and back lands on it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await seed(page);
  await page.goto(earlierChildUrl);
  await expectChildOverWorkingChat(page);
});

test('an earlier session’s child waits for the session list that places it in the working chat', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  let release!: () => void;
  const sessionListHeld = new Promise<void>((resolve) => {
    release = resolve;
  });
  await seed(page, { sessionListHeld });
  try {
    await page.goto(earlierChildUrl);
    // The link was taken in and the working chat is bound, but no list has
    // said whose session the child's reporter is.
    await expect(page).not.toHaveURL(/[?&]child=/, { timeout: 15_000 });
    await expect(page.locator('.chat-dock__active-identity-title')).toHaveText(
      parentTitle,
      { timeout: 15_000 },
    );
    await expect(
      page.getByRole('navigation', { name: 'Chat breadcrumb' }),
    ).toHaveCount(0);
    await expect(page.locator('.imported-conversation-pane')).toHaveCount(0);
  } finally {
    release();
  }
  await expectChildOverWorkingChat(page);
});

test('legacy Activity session URL reads that exact session in Chat', async ({
  page,
}) => {
  await seed(page);
  await page.goto(`/?surface=activity&session=${parent}`);
  await expect(
    page.getByRole('log', { name: 'Conversation transcript' }),
  ).toContainText('Parent answer with a child review.', { timeout: 15_000 });
  await expect(page.locator('.imported-conversation-pane')).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Chat breadcrumb' }),
  ).toHaveCount(0);
  await expect(page.getByText('Activity', { exact: true })).toHaveCount(0);
});
