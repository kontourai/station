import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import {
  deleteAgent,
  pressAgentChat,
  seedAgent,
  testWithReadyEngine,
  waitForAgentRemoved,
  waitForSeededAgent,
} from './helpers/agents-journey';

const openingPrompt = 'start the task';

function queueFiles(root: string) {
  return {
    steps: `${root}/queue-steps.json`,
    release: `${root}/release-turn-`,
    record: `${root}/queue-prompts.jsonl`,
  };
}

interface QueueProbe {
  composer: Locator;
  prompts(): { text: string; sessionId: string }[];
  release(turn: number): void;
}

const test = testWithReadyEngine.extend<{ activeQueue: QueueProbe }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo.
  readyEngineArguments: async ({}, use, testInfo) => {
    const files = queueFiles(testInfo.outputDir);
    mkdirSync(dirname(files.steps), { recursive: true });
    writeFileSync(
      files.steps,
      JSON.stringify([
        { kind: 'text', text: 'Waiting at the queue fixture boundary.' },
        { kind: 'wait-file', prefix: files.release },
        { kind: 'text', text: 'Finished.' },
      ]),
    );
    writeFileSync(files.record, '');
    await use(['--prompt-steps', files.steps, '--record', files.record]);
  },
  activeQueue: async (
    { authenticatedRequest, page, readyEngine },
    use,
    testInfo,
  ) => {
    const files = queueFiles(testInfo.outputDir);
    const slug = `e2e-live-queue-${randomUUID().slice(0, 12)}`;
    const name = 'Queue E2E Agent';
    const prompts = () =>
      readFileSync(files.record, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              method?: string;
              sessionId: string;
              prompt: { type: string; text?: string }[];
            },
        )
        .filter((entry) => entry.method === 'session/prompt')
        .map(({ sessionId, prompt }) => ({
          sessionId,
          text:
            prompt
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join('')
              .split('\n')
              .at(-1) ?? '',
        }));
    const release = (turn: number) =>
      writeFileSync(`${files.release}${turn}`, '');
    try {
      await seedAgent(authenticatedRequest, {
        slug,
        name,
        execution: { agentConnectionId: readyEngine.id },
      });
      await waitForSeededAgent(authenticatedRequest, slug);
      // Startup of the live stream can refresh the draft's connection reads.
      // Wait for the browser to connect before using Start.
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.ok() &&
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname === '/api/orchestration/events',
        ),
        (async () => {
          await page.goto(`/agents/${slug}`);
          await pressAgentChat(page);
        })(),
      ]);
      const draft = page
        .getByRole('region', { name: 'New chat', exact: true })
        .getByRole('form', { name: 'Start work', exact: true });
      await expect(
        draft.getByRole('button', { name: `${name}; Default`, exact: true }),
      ).toBeVisible();
      await draft
        .getByRole('textbox', {
          name: 'What would you like done?',
          exact: true,
        })
        .fill(openingPrompt);
      const start = draft.getByRole('button', { name: 'Start', exact: true });
      await expect(start).toBeEnabled();
      await start.click();
      const composer = page
        .getByRole('group', { name: 'Message composer', exact: true })
        .getByRole('textbox');
      await expect(
        page.getByText('Waiting at the queue fixture boundary.', {
          exact: true,
        }),
      ).toBeVisible();
      await expect(composer).toBeEditable();
      await expect
        .poll(() => prompts().map((entry) => entry.text))
        .toEqual([openingPrompt]);
      await use({ composer, prompts, release });
    } finally {
      for (const turn of [1, 2, 3]) release(turn);
      await deleteAgent(authenticatedRequest, slug);
      await waitForAgentRemoved(authenticatedRequest, slug);
    }
  },
});

function queueButton(page: Page, count: number) {
  return page.getByRole('button', {
    name: `Waiting · ${count}`,
    exact: true,
  });
}

async function enqueue(
  page: Page,
  composer: Locator,
  text: string,
  pending: number,
) {
  await composer.fill(text);
  // After the dock switches layouts the draft can be editable while the
  // chat is still opening. Enter only queues once sending is available.
  await expect(
    page.getByRole('button', { name: 'Queue for next turn', exact: true }),
  ).toBeEnabled();
  await composer.press('Enter');
  await expect(queueButton(page, pending)).toBeVisible();
}

async function openQueue(page: Page, pending: number) {
  const trigger = queueButton(page, pending);
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const queue = page.getByRole('dialog', {
    name: 'Waiting messages',
    exact: true,
  });
  await expect(queue).toBeVisible();
  return queue;
}

test.describe('Pending message queue (#613)', () => {
  test('reorders a mid-turn queue, edits a queued message, and drains in the reordered order', async ({
    page,
    activeQueue,
  }) => {
    test.setTimeout(120_000);
    const { composer, prompts, release } = activeQueue;
    const [{ sessionId }] = prompts();
    expect(sessionId).toBeTruthy();

    await enqueue(page, composer, 'queued alpha', 1);
    await enqueue(page, composer, 'queued beta', 2);
    expect(prompts()).toEqual([{ sessionId, text: openingPrompt }]);

    const queue = await openQueue(page, 2);
    const alpha = queue.locator('.queued-message', { hasText: 'queued alpha' });
    const beta = queue.locator('.queued-message', { hasText: 'queued beta' });
    await expect(alpha.locator('.queued-message__order')).toHaveText('1');
    await expect(beta.locator('.queued-message__order')).toHaveText('2');

    await beta
      .getByRole('combobox', { name: 'Move message', exact: true })
      .selectOption('up');
    await expect(beta.locator('.queued-message__order')).toHaveText('1');
    await expect(alpha.locator('.queued-message__order')).toHaveText('2');
    await expect(queue.locator('.queued-message').first()).toContainText(
      'queued beta',
    );

    await queue
      .getByRole('button', { name: 'Edit message: queued alpha', exact: true })
      .click();
    await expect(composer).toHaveValue('queued alpha');
    await composer.fill('queued alpha edited');
    await page
      .getByRole('region', { name: 'Dock', exact: true })
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    await expect(
      queue.getByText('queued alpha edited', { exact: true }),
    ).toBeVisible();
    await queue
      .getByRole('button', { name: 'Close waiting messages', exact: true })
      .click();

    release(1);
    const firstTwo = [
      { sessionId, text: openingPrompt },
      { sessionId, text: 'queued beta' },
    ];
    await expect.poll(prompts).toEqual(firstTwo);
    const remaining = await openQueue(page, 1);
    await expect(
      remaining.getByText('queued alpha edited', { exact: true }),
    ).toBeVisible();
    await remaining
      .getByRole('button', { name: 'Close waiting messages', exact: true })
      .click();

    release(2);
    await expect
      .poll(prompts)
      .toEqual([...firstTwo, { sessionId, text: 'queued alpha edited' }]);
    await expect(queueButton(page, 1)).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: /^Waiting · [0-9]+$/ }),
    ).toHaveCount(0);
    release(3);
    await expect(
      page.getByRole('button', { name: 'Stop the current turn', exact: true }),
    ).toHaveCount(0);
    expect(prompts()).toEqual([
      ...firstTwo,
      { sessionId, text: 'queued alpha edited' },
    ]);
  });

  // A long follow-up must not widen the queue panel: it pushed the panel, and
  // the composer's controls under it, off the screen. #5648 increased the
  // current preview to four lines; Edit still reveals the complete message.
  for (const [label, viewport] of [
    ['390px', { width: 390, height: 844 }],
    ['desktop', { width: 1280, height: 900 }],
  ] as const) {
    test(`long queued messages stay inside the panel and the screen at ${label}`, async ({
      page,
      activeQueue,
    }, testInfo) => {
      test.setTimeout(90_000);
      const { composer, prompts, release } = activeQueue;
      await page.setViewportSize(viewport);
      const prose =
        `${'a long follow-up about scrolling to the bottom of the chat '.repeat(40)}`.slice(
          0,
          2000,
        );
      const token = 'x'.repeat(300);
      await enqueue(page, composer, prose, 1);
      await enqueue(page, composer, token, 2);
      expect(prompts().map((entry) => entry.text)).toEqual([openingPrompt]);
      const queue = await openQueue(page, 2);
      const rows = queue.locator('.queued-message');
      await expect(rows).toHaveCount(2);

      const geometry = await page.evaluate(() => {
        const box = (selector: string) =>
          [...document.querySelectorAll(selector)].map((element) => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, height: rect.height };
          });
        const text = [
          ...document.querySelectorAll(
            '.queued-messages .queued-message__body',
          ),
        ].map((element) => {
          const style = getComputedStyle(element);
          const fontSize = Number.parseFloat(style.fontSize);
          const declared = Number.parseFloat(style.lineHeight);
          return {
            height: element.getBoundingClientRect().height,
            // `normal` line height is about 1.2em; allow 1.3em.
            lineHeight: Number.isFinite(declared) ? declared : fontSize * 1.3,
            lineClamp: Number.parseInt(style.webkitLineClamp, 10),
            clipped: element.scrollHeight > element.clientHeight,
          };
        });
        return {
          viewport: innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          panel: box('.queued-messages'),
          rows: box('.queued-messages .queued-message'),
          buttons: box(
            '.queued-messages .queued-message button, .queued-messages .queued-message select',
          ),
          composer: box('.chat-input'),
          text,
        };
      });
      await page.screenshot({
        path: testInfo.outputPath(`long-queued-${label}.png`),
      });
      const within = (boxes: Array<{ left: number; right: number }>) =>
        boxes.every(
          (rect) => rect.left >= -0.5 && rect.right <= geometry.viewport + 0.5,
        );
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewport);
      expect(within(geometry.panel), JSON.stringify(geometry.panel)).toBe(true);
      expect(within(geometry.rows), JSON.stringify(geometry.rows)).toBe(true);
      expect(geometry.buttons.length).toBeGreaterThan(0);
      expect(within(geometry.buttons), JSON.stringify(geometry.buttons)).toBe(
        true,
      );
      expect(within(geometry.composer), JSON.stringify(geometry.composer)).toBe(
        true,
      );
      expect(geometry.text).toHaveLength(2);
      for (const { height, lineHeight, lineClamp, clipped } of geometry.text) {
        expect(lineClamp).toBe(4);
        expect(height).toBeLessThanOrEqual(lineHeight * 4 + 1);
        // There is more text than the two lines show.
        expect(clipped).toBe(true);
      }

      // The full text is reachable through Edit.
      await queue
        .getByRole('button', { name: `Edit message: ${token}`, exact: true })
        .click();
      await expect(composer).toHaveValue(token);
      await page
        .getByRole('region', { name: 'Queue', exact: true })
        .getByRole('button', { name: 'Cancel', exact: true })
        .click();
      await queue
        .getByRole('button', { name: 'Close waiting messages', exact: true })
        .click();
      for (const turn of [1, 2, 3]) release(turn);
      await expect
        .poll(() => prompts().map((entry) => entry.text))
        .toEqual([openingPrompt, prose, token]);
      await expect(
        page.getByRole('button', {
          name: 'Stop the current turn',
          exact: true,
        }),
      ).toHaveCount(0);
    });
  }
});
