import type { ConversationAgentSchedule } from '@kontourai/station-contracts/agent-schedule';
import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import { expect, type Page, type Route } from '@playwright/test';
import { buildLongSessionTurns } from './fixtures/long-session';
import { mockChatShell } from './helpers/chat-shell-fixture';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  installJourneyProfile,
  profileJourney,
} from './helpers/journey-profile';
import { LAZY_CHUNK_ALLOWANCE_MS } from './helpers/lazy-chunk-allowance';
import { mockLongTranscriptConversation } from './helpers/long-transcript-conversation';
import { installMockOrchestrationSse } from './helpers/orchestration';
import {
  attachTimeline,
  inputFreeFramesAfter,
  installTranscriptFrameSampler,
  markTimeline,
  type TranscriptFrame,
  trackedRowDrift,
  trackTimelineRow,
  waitForStableTranscript,
} from './helpers/transcript-frame-sampler';

/*
 * Owner report: "space appears below / above while the conversation loads".
 * These journeys open a long, Markdown-heavy conversation on a throttled
 * phone viewport and hold each asynchronous step (the conversation-open read,
 * the code-split renderers) behind an explicit gate, so every loading phase is
 * a deterministic frame range in the recorded timeline rather than a race.
 *
 * Every frame is sampled by `transcript-frame-sampler.ts`; each test attaches
 * that timeline (and the run records video) so a failure carries the frames
 * that broke the invariant.
 */

test.use({
  serviceWorkers: 'block',
  viewport: { width: 390, height: 844 },
  video: { mode: 'on', size: { width: 390, height: 844 } },
});

const THREAD_ID = 'thread-load-stability';
// The composer's placeholder while the conversation-open read is in flight:
// "Start typing. You can send once this chat opens…", shortened to
// "Start typing…" in the one-row phone bar.
const OPENING_PLACEHOLDER =
  /^Start typing(?:…|\. You can send once this chat opens…)$/;
const CPU_THROTTLE_RATE = 4;
// Code-split chunks a transcript row needs after its first paint: the Markdown
// renderer, the worker-backed highlighter and the completed-turn footers.
const LATE_ROW_CHUNKS =
  /\/assets\/(MarkdownRenderer|highlight-client|TurnActionsMenu|ShareAnswerButton|AttachAnswerToTaskButton|CheckpointRestoreButton)-[^/]*\.js$/;

function markdownReply(index: number) {
  return [
    `Transcript fixture ${index}: answer.`,
    '',
    'Here is the change:',
    '',
    '```ts',
    `export const value${index} = ${index};`,
    `export function read${index}() {`,
    `  return value${index} * 2;`,
    '}',
    '```',
    '',
    `- first point about ${index}`,
    '- second point',
    '- third point',
  ].join('\n');
}

interface Gate {
  release(): void;
  readonly held: number;
  readonly released: boolean;
}

const pendingGates = new WeakMap<
  Page,
  { gates: Gate[]; routes: Set<Promise<void>> }
>();

test.afterEach(async ({ page }) => {
  const pending = pendingGates.get(page);
  if (!pending) return;
  for (const held of pending.gates) held.release();
  await Promise.all(pending.routes);
  pendingGates.delete(page);
});

function gate(): Gate & { wait(): Promise<void> } {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let held = 0;
  let released = false;
  return {
    release() {
      released = true;
      open();
    },
    get held() {
      return held;
    },
    get released() {
      return released;
    },
    async wait() {
      held += 1;
      await opened;
    },
  };
}

async function mockTranscriptSupportReads(page: Page, threadId: string) {
  await page.route(
    (url) =>
      url.pathname ===
      `/api/orchestration/sessions/${threadId}/worktree-settlement`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: { success: true, data: { settlement: null, worktree: null } },
          })
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/api/projects/default/chat-defaults', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            success: true,
            data: {
              version: 'station.project-chat-defaults/v1',
              projectSlug: 'default',
              model: { selection: 'fixed', lastUsed: [] },
              approvalMode: {
                selection: 'fixed',
                resolved: { source: 'none' },
              },
            } satisfies ProjectChatDefaultsView,
          },
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    (url) =>
      url.pathname === '/api/terminal/runs' &&
      url.searchParams.get('conversationId') === threadId,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data: { runs: [] } } })
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    `**/api/orchestration/agent-schedule/${threadId}`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: {
              success: true,
              data: {
                wakeUps: [],
                jobProposals: [],
                jobs: [],
              } satisfies ConversationAgentSchedule,
            },
          })
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    (url) =>
      url.pathname ===
      `/api/orchestration/session-reads/${threadId}/turn-directory`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 404,
            json: {
              success: false,
              code: 'session_not_found',
              error: 'Session not found',
            },
          })
        : rejectUnexpectedFixtureRequest(route),
  );
}

async function openThrottledConversation(
  page: Page,
  { holdMarkdownRenderer = true }: { holdMarkdownRenderer?: boolean } = {},
) {
  const conversationOpen = gate();
  const lateChunks = gate();
  const pendingRoutes = new Set<Promise<void>>();
  pendingGates.set(page, {
    gates: [conversationOpen, lateChunks],
    routes: pendingRoutes,
  });
  const trackRoute = async (operation: () => Promise<void>) => {
    const pending = operation();
    pendingRoutes.add(pending);
    try {
      await pending;
    } finally {
      pendingRoutes.delete(pending);
    }
  };
  await installTranscriptFrameSampler(page);
  await page.addInitScript(() =>
    localStorage.setItem('debug', 'app:transcript-layout'),
  );
  await mockChatShell(page);
  await installMockOrchestrationSse(page);
  const turns = buildLongSessionTurns({
    threadId: THREAD_ID,
    turnCount: 400,
    replyText: markdownReply,
  });
  const requestedWindows: string[] = [];
  await mockLongTranscriptConversation(page, {
    threadId: THREAD_ID,
    title: 'Load stability',
    turns: () => turns,
    onWindow: (url) => requestedWindows.push(url),
  });
  await mockTranscriptSupportReads(page, THREAD_ID);
  // Registered after the fixture, so these run first and fall back to it.
  await page.route(`**/api/conversations/${THREAD_ID}/open`, (route: Route) =>
    trackRoute(async () => {
      await conversationOpen.wait();
      await route.fallback();
    }),
  );
  await page.route(
    `**/api/orchestration/conversations/${THREAD_ID}/event-window**`,
    (route: Route) =>
      trackRoute(async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await route.fallback();
      }),
  );
  await page.route(LATE_ROW_CHUNKS, (route: Route) =>
    trackRoute(async () => {
      if (
        !holdMarkdownRenderer &&
        route.request().url().includes('/MarkdownRenderer-')
      )
        return route.continue();
      await lateChunks.wait();
      await route.continue();
    }),
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', {
    rate: CPU_THROTTLE_RATE,
  });
  await page.goto(`/?dock=open&maximize=true&chat=${THREAD_ID}`);
  const transcript = page.getByRole('log', { name: 'Conversation transcript' });
  // The first page renders rows from their readable source before any late
  // chunk resolves.
  await expect(
    transcript.getByText('Transcript fixture 399: prompt.', { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await markTimeline(page, 'rows-visible');
  expect(requestedWindows).toHaveLength(1);
  // The open read is still held, so the load is in progress and says so; the
  // later `expectConversationLoaded` waits are not satisfied up front.
  await expect(page.getByTestId('chat-dock-loading-announcement')).toHaveText(
    /\S/,
  );
  await expect(page.locator('.chat-input textarea')).toHaveAttribute(
    'placeholder',
    OPENING_PLACEHOLDER,
  );
  return { conversationOpen, lateChunks, transcript, cdp };
}

/**
 * The conversation has finished loading: the dock's loading announcement has
 * gone quiet and the composer no longer names the wait.
 */
async function expectConversationLoaded(page: Page) {
  await expect(page.getByTestId('chat-dock-loading-announcement')).toHaveText(
    '',
  );
  await expect(page.locator('.chat-input textarea')).not.toHaveAttribute(
    'placeholder',
    OPENING_PLACEHOLDER,
  );
}

function phaseFrames(
  frames: TranscriptFrame[],
  marks: Array<{ t: number; label: string }>,
  from: string,
) {
  const start = marks.find((mark) => mark.label === from)?.t;
  if (start === undefined) throw new Error(`no ${from} mark`);
  return frames.filter((frame) => frame.t >= start);
}

function blankViewportFrames(frames: TranscriptFrame[]) {
  return frames.filter(
    (frame) =>
      frame.log &&
      frame.rows > 0 &&
      frame.clientHeight > 0 &&
      frame.rowsInViewport === 0,
  );
}

test('a cold open on a throttled phone settles pinned to the newest message', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { conversationOpen, lateChunks, transcript } =
    await openThrottledConversation(page);
  await page.screenshot({
    path: testInfo.outputPath('01-rows-visible.png'),
  });

  // The open read lands while the rows still show their source text.
  conversationOpen.release();
  await expectConversationLoaded(page);
  await markTimeline(page, 'open-resolved');
  await page.screenshot({
    path: testInfo.outputPath('02-open-resolved.png'),
  });

  // Then the late renderers arrive and every row grows into its final shape.
  expect(lateChunks.held, 'rows waited on a late chunk').toBeGreaterThan(0);
  lateChunks.release();
  await expect(transcript.locator('pre').first()).toBeVisible({
    timeout: LAZY_CHUNK_ALLOWANCE_MS,
  });
  await markTimeline(page, 'chunks-resolved');
  await waitForStableTranscript(page, 30);
  await markTimeline(page, 'settled');
  await page.screenshot({ path: testInfo.outputPath('03-settled.png') });

  const timeline = await attachTimeline(page, testInfo, 'cold-open-timeline');
  // The product's opt-in tracer (enabled above) attached to the real
  // transcript and saw its rows resize.
  const trace = await page.evaluate(
    () =>
      (
        window as unknown as {
          __stationTranscriptTrace?: {
            dump(): { records: Array<{ kind: string; target?: string }> };
          };
        }
      ).__stationTranscriptTrace?.dump() ?? null,
  );
  expect(trace?.records.some((record) => record.kind === 'attach')).toBe(true);
  expect(
    trace?.records.some(
      (record) => record.kind === 'resize' && record.target?.startsWith('row:'),
    ),
  ).toBe(true);
  const settled = phaseFrames(timeline.frames, timeline.marks, 'settled');
  const loaded = phaseFrames(timeline.frames, timeline.marks, 'rows-visible');
  expect(timeline.inputs, 'the journey has no reader input').toEqual([]);
  // Nobody scrolled, so nothing may leave the transcript short of its end.
  expect(settled.length).toBeGreaterThan(0);
  expect(
    Math.max(...settled.map((frame) => frame.distanceFromBottom)),
    'a settled, unscrolled transcript sits at its newest message',
  ).toBeLessThanOrEqual(2);
  expect(
    settled.some((frame) => frame.scrollToBottom),
    'no reader moved, so no Scroll to bottom control',
  ).toBe(false);
  expect(blankViewportFrames(loaded)).toEqual([]);
  // The open read landing changes nothing about the transcript's frame: its
  // wait is announced, not drawn as a panel under the newest message.
  const heights = loaded.map((frame) => frame.clientHeight);
  expect(
    Math.max(...heights) - Math.min(...heights),
    'the transcript kept its height while the conversation finished loading',
  ).toBeLessThanOrEqual(2);
  // From the first frame the chat body shows a transcript-shaped region (the
  // loading filler, then the list), it never drops it: without one the
  // composer loses the flex fill that holds it at the bottom and jumps.
  const firstRegion = timeline.frames.findIndex(
    (frame) => frame.log || frame.filler,
  );
  expect(firstRegion, 'the loading filler was sampled').toBeGreaterThanOrEqual(
    0,
  );
  expect(
    timeline.frames
      .slice(firstRegion)
      .filter((frame) => !frame.log && !frame.filler)
      .map((frame) => ({
        t: frame.t,
        loadingAnnouncement: frame.loadingAnnouncement,
      })),
    'frames with no transcript region',
  ).toEqual([]);
});

/*
 * The composer re-measures the room it reserves whenever a row beside it
 * appears or leaves: the long-load controls, the loading announcement, the
 * filler. That measurement used to lay the composer out one line shorter for
 * a moment; the transcript took the line, the browser clamped its pinned
 * scroll position to the taller box, and the next painted frame showed a
 * one-line gap under the newest message.
 */
test('the composer measuring itself never opens a gap under the newest message', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await installJourneyProfile(page);
  const { conversationOpen, lateChunks, transcript } =
    await openThrottledConversation(page, { holdMarkdownRenderer: false });
  lateChunks.release();
  conversationOpen.release();
  await expectConversationLoaded(page);
  await waitForStableTranscript(page, 30);
  await markTimeline(page, 'loaded');
  await page.screenshot({ path: testInfo.outputPath('composer-loaded.png') });
  // A draft that grows past one line, then is cleared again.
  const draft = page.locator('.chat-input textarea');
  const draftText = 'first line\nsecond line\nthird';
  await profileJourney(
    page,
    testInfo,
    'reply-composer',
    {
      turns: 400,
      cpuThrottleRate: CPU_THROTTLE_RATE,
      draftCharacters: draftText.length,
    },
    async () => {
      await draft.click();
      await page.keyboard.type('first line', { delay: 30 });
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('second line', { delay: 30 });
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('third', { delay: 30 });
      await expect(draft).toHaveValue(draftText);
      await expect(draft).toBeFocused();
      await waitForStableTranscript(page, 10);
      await markTimeline(page, 'typed');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await expect(draft).toHaveValue('');
      await waitForStableTranscript(page, 10);
      await markTimeline(page, 'cleared');
    },
  );
  const timeline = await attachTimeline(page, testInfo, 'composer-timeline');
  const rowsVisible = timeline.marks.find(
    (mark) => mark.label === 'rows-visible',
  )!.t;
  const framed = timeline.frames.filter(
    (frame) => frame.t >= rowsVisible && frame.log,
  );
  expect(framed.length).toBeGreaterThan(0);
  expect(
    framed.filter((frame) => !frame.composer).map((frame) => frame.t),
    'frames with a transcript but no measurable composer surface',
  ).toEqual([]);
  expect(
    framed
      .filter((frame) => frame.distanceFromBottom > 1)
      .map((frame) => ({ t: frame.t, gap: frame.distanceFromBottom })),
    'frames that painted space under the newest message',
  ).toEqual([]);
  expect(
    framed
      .filter(
        (frame) =>
          Math.abs(frame.composer!.top - frame.composer!.regionBottom) > 0.5,
      )
      .map((frame) => ({
        t: frame.t,
        offset: frame.composer!.top - frame.composer!.regionBottom,
      })),
    'frames where the visible composer edge came loose from the transcript',
  ).toEqual([]);
  await expect(transcript).toBeVisible();
});

for (const { device, width, narrowWidth, repeats, scrolls } of [
  // The one-row phone bar's draft sits between `+` and the trailing
  // controls, so the phone text is the length that still fits it at 320px.
  { device: 'phone', width: 390, narrowWidth: 320, repeats: 2, scrolls: false },
  {
    device: 'desktop',
    width: 1440,
    narrowWidth: 900,
    repeats: 9,
    scrolls: true,
  },
]) {
  for (const theme of ['dark', 'light']) {
    test(`a reply draft stays readable through width-only resize (${device}, ${theme})`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height: 844 });
      const { conversationOpen, lateChunks, transcript } =
        await openThrottledConversation(page, { holdMarkdownRenderer: false });
      lateChunks.release();
      conversationOpen.release();
      await expectConversationLoaded(page);
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      await waitForStableTranscript(page, 30);
      const draft = page.locator('.chat-input textarea');
      const original = await draft.elementHandle();
      if (!original) throw new Error('Missing mounted draft');
      const text =
        'A draft that stays readable while the chat narrows. '.repeat(repeats);
      await draft.fill(text);
      await draft.focus();
      await waitForStableTranscript(page, 30);
      const measure = () =>
        draft.evaluate((textarea: HTMLTextAreaElement) => ({
          width: textarea.getBoundingClientRect().width,
          height: textarea.getBoundingClientRect().height,
          clientHeight: textarea.clientHeight,
          scrollHeight: textarea.scrollHeight,
          overflowY: getComputedStyle(textarea).overflowY,
          value: textarea.value,
          focused: document.activeElement === textarea,
          selectionStart: textarea.selectionStart,
          selectionEnd: textarea.selectionEnd,
          viewportHeight: innerHeight,
        }));
      const before = await measure();
      await page.screenshot({ path: testInfo.outputPath('draft-wide.png') });
      await page.setViewportSize({ width: narrowWidth, height: 844 });
      await waitForStableTranscript(page, 30);
      const after = await measure();
      await page.screenshot({ path: testInfo.outputPath('draft-narrow.png') });
      await testInfo.attach('draft-width', {
        body: JSON.stringify({ before, after }),
        contentType: 'application/json',
      });
      expect(after.viewportHeight).toBe(before.viewportHeight);
      expect(after.width).toBeLessThan(before.width);
      expect(after.scrollHeight).toBeGreaterThan(before.scrollHeight);
      expect(
        await draft.evaluate(
          (textarea, initial) => textarea === initial,
          original,
        ),
      ).toBe(true);
      expect(after.value).toBe(text);
      expect(after.focused).toBe(true);
      expect(after.selectionStart).toBe(before.selectionStart);
      expect(after.selectionEnd).toBe(before.selectionEnd);
      if (scrolls) {
        expect(after.scrollHeight).toBeGreaterThan(after.clientHeight);
        expect(after.overflowY).toBe('auto');
        // Page Up scrolls the box on some platforms and moves the caret on
        // others, where the box follows only once the caret leaves view. What
        // matters is that the draft's first line can be brought into view.
        const position = () =>
          draft.evaluate((textarea: HTMLTextAreaElement) => ({
            caret: textarea.selectionStart,
            scrollTop: textarea.scrollTop,
          }));
        await draft.evaluate((textarea) => {
          textarea.scrollTop = textarea.scrollHeight;
        });
        const limit = Math.ceil(after.scrollHeight / after.clientHeight) + 2;
        const pageUntil = async (
          key: 'PageUp' | 'PageDown',
          done: (scrollTop: number) => boolean,
        ) => {
          const seen = [await position()];
          while (seen.length <= limit && !done(seen.at(-1)!.scrollTop)) {
            await draft.press(key);
            await waitForStableTranscript(page, 3);
            seen.push(await position());
          }
          return seen;
        };
        const up = await pageUntil('PageUp', (top) => top === 0);
        const down = await pageUntil('PageDown', (top) => top > 0);
        await testInfo.attach('draft-paging', {
          body: JSON.stringify({ up, down }),
          contentType: 'application/json',
        });
        expect(up[0]!.scrollTop, 'the draft overflows').toBeGreaterThan(0);
        expect(up.at(-1)!.scrollTop, JSON.stringify(up)).toBe(0);
        expect(down.at(-1)!.scrollTop, JSON.stringify(down)).toBeGreaterThan(0);
      } else {
        expect(after.scrollHeight).toBeLessThanOrEqual(after.clientHeight + 1);
      }
      expect(
        await transcript.evaluate(
          (element) =>
            element.scrollHeight - element.scrollTop - element.clientHeight,
        ),
      ).toBeLessThanOrEqual(1);
      await page.setViewportSize({ width, height: 844 });
      await waitForStableTranscript(page, 30);
      const restored = await measure();
      expect(restored.height).toBe(before.height);
      expect(restored.value).toBe(text);
      expect(restored.focused).toBe(true);
      expect(
        await draft.evaluate(
          (textarea, initial) => textarea === initial,
          original,
        ),
      ).toBe(true);
      expect(
        await transcript.evaluate(
          (element) =>
            element.scrollHeight - element.scrollTop - element.clientHeight,
        ),
      ).toBeLessThanOrEqual(1);
    });
  }
}

test('a long load over a shown transcript adds no row and keeps the draft open', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { conversationOpen, lateChunks, transcript } =
    await openThrottledConversation(page, { holdMarkdownRenderer: false });
  lateChunks.release();
  // Past the long-wait delay, the announcement names the longer wait...
  await expect(page.getByTestId('chat-dock-loading-announcement')).toHaveText(
    /Taking longer than usual/,
    { timeout: 20_000 },
  );
  await page.screenshot({ path: testInfo.outputPath('long-wait-390.png') });
  // ...but nothing is drawn under the rows (no row, no new-chat escape), and
  // the draft stays editable while Send waits for the open read.
  await expect(
    page.locator('.chat-dock__body > .session-history-controls'),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Start new chat' }),
  ).toHaveCount(0);
  await expect(page.locator('.chat-input textarea')).toBeEditable();
  await expect(transcript).toBeVisible();
  conversationOpen.release();
  await expectConversationLoaded(page);
});

test('a reader scrolled up keeps their row while late content renders', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { conversationOpen, lateChunks, transcript } =
    await openThrottledConversation(page);
  conversationOpen.release();
  await expectConversationLoaded(page);
  await waitForStableTranscript(page);

  await transcript.hover();
  await page.mouse.wheel(0, -900);
  await expect(
    page.getByRole('button', { name: 'Scroll to bottom' }),
  ).toBeVisible();
  await waitForStableTranscript(page);
  // The row the transcript keeps: the first one still showing at the top of
  // the viewport (`captureChatScrollAnchor`). A row below it moves whenever
  // this one grows, and that movement is the content, not a jump.
  const anchor = await transcript.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const row = [
      ...element.querySelectorAll<HTMLElement>(
        '.chat-message-anchor[data-chat-message-key]',
      ),
    ].find(
      (candidate) => candidate.getBoundingClientRect().bottom > bounds.top,
    );
    return row
      ? {
          key: row.dataset.chatMessageKey ?? '',
          offset: row.getBoundingClientRect().top - bounds.top,
        }
      : null;
  });
  expect(anchor, 'a row to keep').not.toBeNull();
  await trackTimelineRow(page, anchor!.key);
  await markTimeline(page, 'reader-anchored');
  await page.screenshot({
    path: testInfo.outputPath('01-reader-anchored.png'),
  });

  expect(lateChunks.held, 'rows waited on a late chunk').toBeGreaterThan(0);
  lateChunks.release();
  await expect(transcript.locator('pre').first()).toBeAttached();
  await waitForStableTranscript(page, 30);
  await markTimeline(page, 'settled');
  await page.screenshot({ path: testInfo.outputPath('02-settled.png') });

  const timeline = await attachTimeline(page, testInfo, 'reader-timeline');
  const after = inputFreeFramesAfter(
    timeline,
    timeline.marks.find((mark) => mark.label === 'reader-anchored')!.t,
  );
  const drift = trackedRowDrift(after, timeline.inputs);
  await testInfo.attach('reader-drift.json', {
    contentType: 'application/json',
    body: JSON.stringify({ anchor, drift }),
  });
  expect(
    drift.frames,
    'the kept row was compared across frames',
  ).toBeGreaterThan(10);
  expect(drift.unmounted, 'the kept row stayed mounted').toBe(0);
  expect(
    drift.max,
    'the kept row moved between input-free frames',
  ).toBeLessThanOrEqual(2);
  const final = after.at(-1)!;
  expect(Math.abs(final.tracked!.offset - anchor!.offset)).toBeLessThanOrEqual(
    2,
  );
  expect(blankViewportFrames(after)).toEqual([]);
});

test('loading earlier history into the virtualized transcript never blanks the viewport', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { conversationOpen, lateChunks, transcript } =
    await openThrottledConversation(page);
  conversationOpen.release();
  lateChunks.release();
  await expect(transcript.locator('pre').first()).toBeAttached();
  await waitForStableTranscript(page, 30);
  const earlier = page.getByRole('button', { name: 'Earlier messages' });
  await expect(
    transcript.getByTestId('virtualized-transcript-spacer'),
  ).toHaveCount(0);
  // The first window is ten turns (20 messages); one page adds twenty turns,
  // crossing the 40-message virtualization threshold. The reader is up in
  // the history, clear of the auto-load band at the top, when they ask for
  // the page before it.
  const scrollTop = await transcript.evaluate((element) => element.scrollTop);
  await transcript.hover();
  await page.mouse.wheel(0, -(scrollTop - 500));
  await expect(
    page.getByRole('button', { name: 'Scroll to bottom' }),
  ).toBeVisible();
  await waitForStableTranscript(page);
  const anchor = await transcript.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const row = [
      ...element.querySelectorAll<HTMLElement>(
        '.chat-message-anchor[data-chat-message-key]',
      ),
    ].find(
      (candidate) => candidate.getBoundingClientRect().bottom > bounds.top,
    );
    return row
      ? {
          key: row.dataset.chatMessageKey ?? '',
          offset: row.getBoundingClientRect().top - bounds.top,
          scrollTop: element.scrollTop,
        }
      : null;
  });
  expect(anchor, 'a row to keep').not.toBeNull();
  expect(anchor!.scrollTop, 'clear of the 96px auto-load band').toBeGreaterThan(
    200,
  );
  await trackTimelineRow(page, anchor!.key);
  await earlier.evaluate((button) =>
    (button as HTMLElement).focus({ preventScroll: true }),
  );
  await markTimeline(page, 'earlier-pressed');
  await page.keyboard.press('Enter');
  await expect(
    transcript.getByTestId('virtualized-transcript-spacer'),
  ).toHaveAttribute('data-transcript-row-count', '60');
  await waitForStableTranscript(page, 30);
  await markTimeline(page, 'virtualized');
  await page.screenshot({ path: testInfo.outputPath('01-virtualized.png') });
  const timeline = await attachTimeline(page, testInfo, 'earlier-timeline');
  const frames = phaseFrames(
    timeline.frames,
    timeline.marks,
    'earlier-pressed',
  );
  expect(
    frames.some((frame) => frame.rows > 0),
    'the handoff was sampled',
  ).toBe(true);
  expect(blankViewportFrames(frames)).toEqual([]);
  // Twenty turns land above the reader and the list becomes virtualized
  // under them; the row they were reading stays where it was.
  const pressedAt = timeline.marks.find(
    (mark) => mark.label === 'earlier-pressed',
  )!.t;
  const drift = trackedRowDrift(
    inputFreeFramesAfter(timeline, pressedAt),
    timeline.inputs,
  );
  await testInfo.attach('earlier-drift.json', {
    contentType: 'application/json',
    body: JSON.stringify({ anchor, drift }),
  });
  expect(
    drift.frames,
    'the kept row was compared across frames',
  ).toBeGreaterThan(10);
  expect(
    drift.max,
    'the kept row moved between input-free frames',
  ).toBeLessThanOrEqual(2);
  const final = frames.at(-1)!;
  expect(final.tracked, 'the kept row is still mounted').not.toBeNull();
  expect(Math.abs(final.tracked!.offset - anchor!.offset)).toBeLessThanOrEqual(
    2,
  );
});

test('Scroll to bottom glides to the newest message and hands back to follow', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { conversationOpen, lateChunks, transcript } =
    await openThrottledConversation(page);
  conversationOpen.release();
  lateChunks.release();
  await expect(transcript.locator('pre').first()).toBeAttached();
  await waitForStableTranscript(page, 30);
  await transcript.hover();
  await page.mouse.wheel(0, -1_400);
  const jump = page.getByRole('button', { name: 'Scroll to bottom' });
  await expect(jump).toBeVisible();
  await waitForStableTranscript(page);
  await markTimeline(page, 'jump');
  await jump.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(() =>
      transcript.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThanOrEqual(2);
  await expect(jump).toHaveCount(0);
  await waitForStableTranscript(page);
  await markTimeline(page, 'landed');
  const timeline = await attachTimeline(page, testInfo, 'jump-timeline');
  const jumpAt = timeline.marks.find((mark) => mark.label === 'jump')!.t;
  const trace = await page.evaluate(() =>
    (
      window as Window & {
        __stationTranscriptTrace?: {
          dump(): {
            records: Array<{
              t: number;
              label?: string;
              clientHeight: number;
            }>;
          };
        };
      }
    ).__stationTranscriptTrace!.dump(),
  );
  const glideStart = trace.records.find(
    (record) => record.t >= jumpAt && record.label === 'scroll-to-bottom-start',
  );
  const glideEnd = trace.records.find(
    (record) => record.t >= jumpAt && record.label === 'scroll-to-bottom-end',
  );
  expect(glideStart).toBeDefined();
  expect(glideEnd).toBeDefined();
  const glideFrames = timeline.frames.filter(
    (frame) => frame.t >= glideStart!.t && frame.t < glideEnd!.t,
  );
  expect(glideFrames.length).toBeGreaterThanOrEqual(2);
  expect(
    Math.max(
      ...glideFrames.map((frame) =>
        Math.abs(frame.clientHeight - glideStart!.clientHeight),
      ),
    ),
    'the transcript viewport stays the same size throughout the glide',
  ).toBeLessThanOrEqual(2);
  // Frames after the key press: the press itself is the only input.
  const travel = inputFreeFramesAfter(timeline, jumpAt);
  const tops = travel.map((frame) => frame.scrollTop);
  await testInfo.attach('jump-travel.json', {
    contentType: 'application/json',
    body: JSON.stringify(tops),
  });
  // Frame counts depend on the host; the invariants do not: it only ever
  // moves toward the end, and lands there.
  const final = travel.at(-1)!;
  const intermediate = new Set(tops.filter((top) => top < tops.at(-1)! - 1));
  expect(
    intermediate.size,
    'it passes through positions on the way, not one jump',
  ).toBeGreaterThanOrEqual(2);
  for (let index = 1; index < tops.length; index += 1)
    expect(tops[index]).toBeGreaterThanOrEqual(tops[index - 1] - 1);
  expect(final.distanceFromBottom).toBeLessThanOrEqual(2);
  await expect(transcript).toBeFocused();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(
        (theme) => document.documentElement.setAttribute('data-theme', theme),
        colorScheme,
      );
      await waitForStableTranscript(page);
      const screenshotName = `scroll-glide-${width}-${colorScheme}.png`;
      await page.screenshot({ path: testInfo.outputPath(screenshotName) });
      await testInfo.attach(screenshotName, {
        contentType: 'image/png',
        path: testInfo.outputPath(screenshotName),
      });
    }
  }
});

test('Markdown that arrived before the transcript paints parsed, not as source that grows', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { conversationOpen, transcript } = await openThrottledConversation(
    page,
    { holdMarkdownRenderer: false },
  );
  conversationOpen.release();
  await expectConversationLoaded(page);
  await waitForStableTranscript(page, 30);
  await markTimeline(page, 'settled');
  const timeline = await attachTimeline(page, testInfo, 'first-paint-timeline');
  const rowsVisible = timeline.marks.find(
    (mark) => mark.label === 'rows-visible',
  )!.t;
  // The code fences render as code blocks from the rows' first paint.
  await expect(transcript.locator('pre').first()).toBeAttached();
  expect(
    await transcript.evaluate((element) =>
      element.textContent?.includes('```'),
    ),
    'no row shows its Markdown source',
  ).toBe(false);
  const rowShifts = timeline.shifts.filter(
    (shift) =>
      shift.t >= rowsVisible - 1_000 &&
      shift.value > 0.05 &&
      shift.sources.some((source) => source.startsWith('row:')),
  );
  expect(rowShifts, 'rows that moved because they re-rendered').toEqual([]);
});

test.describe('a finger on the phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const [pace, speed] of [
    ['slow', 200],
    ['fast', 800],
  ] as const) {
    test(`a ${pace} drag up from the newest message leaves it, and stays left`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(120_000);
      const { conversationOpen, lateChunks, transcript, cdp } =
        await openThrottledConversation(page);
      conversationOpen.release();
      lateChunks.release();
      await expect(transcript.locator('pre').first()).toBeAttached();
      await waitForStableTranscript(page, 30);
      const before = await transcript.evaluate((element) => ({
        scrollTop: element.scrollTop,
        short: element.scrollHeight - element.scrollTop - element.clientHeight,
      }));
      expect(before.short, 'starts at the newest message').toBeLessThanOrEqual(
        2,
      );
      const box = (await transcript.boundingBox())!;
      await markTimeline(page, 'drag');
      const start = {
        x: box.x + box.width / 2,
        y: box.y + box.height * 0.05,
      };
      const distance = box.height * 0.9;
      const steps = 10;
      const stepDurationMs = (distance / speed / steps) * 1_000;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [start],
      });
      for (let step = 1; step <= steps; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, stepDurationMs));
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: start.x, y: start.y + (distance * step) / steps }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
      await waitForStableTranscript(page, 30);
      await markTimeline(page, 'settled');
      await attachTimeline(page, testInfo, `touch-${pace}-timeline`);
      const after = await transcript.evaluate((element) => ({
        scrollTop: element.scrollTop,
        short: element.scrollHeight - element.scrollTop - element.clientHeight,
      }));
      await testInfo.attach(`touch-${pace}.json`, {
        contentType: 'application/json',
        body: JSON.stringify({ before, after }),
      });
      expect(
        before.scrollTop - after.scrollTop,
        'the drag moved the transcript',
      ).toBeGreaterThan(100);
      expect(after.short).toBeGreaterThan(100);
      await expect(
        page.getByRole('button', { name: 'Scroll to bottom' }),
      ).toBeVisible();
    });
  }
});

// Owner report: "scrolling manually to the bottom gets there and then scrolls
// back up", while Scroll to bottom worked. Reaching the end removed Scroll to
// bottom from the composer, the composer re-measured itself by shrinking its
// draft, and the browser clamped the transcript up by that much while the
// wheel was still counted as the reader's: the transcript stayed unpinned,
// 18px (desktop, virtualized) or 69px (phone) short. Fixed by #3661's
// measurement; these pin the reader's own path to the end.
test.describe('wheeling back to the newest message', () => {
  for (const [label, viewport, turnCount, virtualized] of [
    ['desktop, virtualized', { width: 1280, height: 900 }, 400, true],
    ['phone, short chat', { width: 390, height: 844 }, 8, false],
  ] as const) {
    test(`stays at the newest message (${label})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await mockChatShell(page);
      await installMockOrchestrationSse(page);
      const threadId = 'thread-wheel-to-end';
      const turns = buildLongSessionTurns({
        threadId,
        turnCount,
        replyText: (index) =>
          `Reply ${index}.\n\n- one\n- two\n- three\n\n${'word '.repeat(40)}`,
      });
      await mockLongTranscriptConversation(page, {
        threadId,
        title: 'Wheel to end',
        turns: () => turns,
      });
      await mockTranscriptSupportReads(page, threadId);
      await page.goto(`/?dock=open&maximize=true&chat=${threadId}`);
      const transcript = page.getByRole('log', {
        name: 'Conversation transcript',
      });
      await expect(
        transcript.getByText(`Reply ${turnCount - 1}.`, { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      if (virtualized) {
        await transcript.hover();
        await page.mouse.wheel(0, -600);
        await expect(
          page.getByRole('button', { name: 'Scroll to bottom' }),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Earlier messages' }).click();
        await expect(
          transcript.getByTestId('virtualized-transcript-spacer'),
        ).not.toHaveCount(0);
        await page.getByRole('button', { name: 'Scroll to bottom' }).click();
      }
      await waitForStableTranscript(page, 30);
      const shortBy = () =>
        transcript.evaluate(
          (element) =>
            element.scrollHeight - element.scrollTop - element.clientHeight,
        );
      await expect.poll(shortBy).toBeLessThanOrEqual(2);
      await transcript.hover();
      await page.mouse.wheel(0, -1_200);
      const jump = page.getByRole('button', { name: 'Scroll to bottom' });
      await expect(jump).toBeVisible();
      // Back down in wheel notches, past the end, the way a person does.
      for (let notch = 0; notch < 30; notch += 1) {
        await page.mouse.wheel(0, 120);
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(resolve)),
        );
      }
      await waitForStableTranscript(page, 30);
      await expect.poll(shortBy).toBeLessThanOrEqual(1);
      await expect(jump).toHaveCount(0);
    });
  }
});

test.describe('keyboard End with virtualized history', () => {
  test.afterEach(async ({ page }, testInfo) => {
    await attachTimeline(page, testInfo, 'keyboard-end-final-timeline');
  });
  for (const settled of [true, false]) {
    test(`reaches the newest message (${settled ? 'settled history' : 'immediate history handoff'})`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1280, height: 900 });
      await installTranscriptFrameSampler(page);
      await page.addInitScript(() =>
        localStorage.setItem('debug', 'app:transcript-layout'),
      );
      await mockChatShell(page);
      await installMockOrchestrationSse(page);
      const threadId = 'thread-keyboard-end';
      const turnCount = 400;
      const turns = buildLongSessionTurns({
        threadId,
        turnCount,
        replyText: (index) =>
          `Reply ${index}.\n\n- one\n- two\n- three\n\n${'word '.repeat(40)}`,
      });
      const requestedWindows: string[] = [];
      await mockLongTranscriptConversation(page, {
        threadId,
        title: 'Keyboard to end',
        turns: () => turns,
        onWindow: (url) => requestedWindows.push(url),
      });
      await mockTranscriptSupportReads(page, threadId);
      await page.goto(`/?dock=open&maximize=true&chat=${threadId}`);
      const transcript = page.getByRole('log', {
        name: 'Conversation transcript',
      });
      const newest = transcript.getByText(`Reply ${turnCount - 1}.`, {
        exact: true,
      });
      await expect(newest).toBeVisible({ timeout: 30_000 });
      await waitForStableTranscript(page, 30);
      await transcript.hover();
      await page.mouse.wheel(0, -600);
      await expect(
        page.getByRole('button', { name: 'Scroll to bottom' }),
      ).toBeVisible();
      await markTimeline(page, 'load-history');
      await page.getByRole('button', { name: 'Earlier messages' }).click();
      await expect(
        transcript.getByTestId('virtualized-transcript-spacer'),
      ).not.toHaveCount(0);
      if (settled) await waitForStableTranscript(page, 30);
      const geometry = () =>
        transcript.evaluate((element) => ({
          scrollTop: element.scrollTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
          distanceFromBottom:
            element.scrollHeight - element.scrollTop - element.clientHeight,
          focused: document.activeElement === element,
        }));
      const before = await geometry();
      await markTimeline(page, 'press-end');
      await transcript.press('End');
      await expect(transcript).toBeFocused();
      await waitForStableTranscript(page, 30);
      await markTimeline(page, 'end-settled');
      const after = await geometry();
      await attachTimeline(page, testInfo, 'keyboard-end-timeline');
      await testInfo.attach('keyboard-end-geometry.json', {
        contentType: 'application/json',
        body: JSON.stringify({ settled, before, after, requestedWindows }),
      });
      expect(
        after.distanceFromBottom,
        'End reaches the newest message and stays there',
      ).toBeLessThanOrEqual(2);
      await expect(newest).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Scroll to bottom' }),
      ).toHaveCount(0);
      if (settled) {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          for (const colorScheme of ['light', 'dark'] as const) {
            await markTimeline(page, `viewport-${width}-${colorScheme}`);
            await page.emulateMedia({ colorScheme });
            await waitForStableTranscript(page, 30);
            expect((await geometry()).distanceFromBottom).toBeLessThanOrEqual(
              2,
            );
            await expect(newest).toBeVisible();
            await expect(
              page.getByRole('button', { name: 'Scroll to bottom' }),
            ).toHaveCount(0);
            const screenshotName = `keyboard-end-${width}-${colorScheme}.png`;
            await page.screenshot({
              path: testInfo.outputPath(screenshotName),
            });
            await testInfo.attach(`keyboard-end-${width}-${colorScheme}`, {
              contentType: 'image/png',
              path: testInfo.outputPath(screenshotName),
            });
          }
        }
      }
    });
  }
});
