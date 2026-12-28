/**
 * Every row Station itself writes into a transcript, beside a person's
 * bubble and an agent's replies, in Chromium at 390px and 1440px, in the
 * dark and light themes and under a custom palette.
 *
 * Station's lines are one marker family (`TranscriptChangeMarker`): a rule
 * with a centred pill, on the answer column, at one pill height, the same
 * space above and below, grouped when adjacent, never the person's bubble.
 * The one row that needs the person (a failed turn with its recovery) stays
 * a card. Set STATION_UI_EVIDENCE_DIR to keep the PNGs.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { APPEARANCE_HOOKS } from '@kontourai/station-contracts/custom-appearance';
import {
  TURN_ENGINE_ENDED_MESSAGE,
  TURN_INTERRUPTED_CONTINUE_PROMPT,
  TURN_INTERRUPTED_MESSAGE,
} from '@kontourai/station-shared/runtime-event-projection';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss, shellStubs } from './transcript-turn-rail-fixture';
import { envelope, observed } from './turn-provenance-fixture';

const answer = (turnId: string, text: string) => ({
  role: 'assistant',
  content: text,
  turnId,
  sessionId: 'thread-1',
  provenance: envelope({
    observedAt: '2026-12-16T10:10:00.000Z',
    requestedModel: observed('gpt-6.3-astra', 'e2'),
  }),
});
const engineFact = (label: string) => ({
  role: 'system',
  content: '',
  contentParts: [{ type: 'transcript-marker', content: label }],
});

const CHECK_BACK =
  '[Station] The check-back you scheduled is due. This message is from Station, not the person. Your note:\n\ncheck the deploy';

/**
 * One of each row. A `notice` row is a `[SYSTEM_EVENT]` the dock hands to
 * `SystemEventMessage`; every other row goes through `MessageBubble`.
 */
const ROWS = [
  { role: 'user', content: 'Ship it' },
  answer('turn-1', 'I will start by reading the inbox guide.'),
  engineFact('Context compacted'),
  engineFact('Rewound to an earlier prompt'),
  answer('turn-2', 'Nothing is exposed, so I will look elsewhere.'),
  {
    role: 'system',
    content: '',
    contentParts: [
      {
        type: 'conversation-context-boundary',
        conversationContextBoundary: {
          boundaryId: 'boundary-a',
          policy: 'empty-next-cold-start',
          priorTranscriptInjected: false,
          successorSessionId: 'session-b',
          consumedAt: '2026-11-12T00:00:00.000Z',
        },
      },
    ],
  },
  answer('turn-3', 'Starting again from the task brief.'),
  {
    role: 'system',
    content: '',
    contentParts: [
      {
        type: 'conversation-handoff',
        conversationHandoff: {
          predecessorSessionId: 'session-a',
          sessionId: 'session-b',
          idempotencyKey: 'handoff-key',
          targetAgentId: 'codex',
          targetConnectionId: 'codex-private-id',
          targetModelId: 'gpt-5',
          createdAt: '2026-08-24T12:00:00.000Z',
          carried: ['authorizedTranscript', 'ownerTenantWorkspace'],
          reset: ['sessionApprovals', 'mcpAndEngineConfiguration'],
        },
      },
    ],
  },
  answer('turn-4', 'Picking the review up here.'),
  { notice: 'User switched to dark mode', event: 'note' },
  answer('turn-4b', 'Noted.'),
  {
    role: 'user',
    content: CHECK_BACK,
    turnId: 'turn-5',
    stationCheckBack: true,
  },
  answer('turn-5', 'The deploy is green.'),
  { notice: TURN_INTERRUPTED_MESSAGE, event: 'interrupted' },
  {
    role: 'user',
    content: TURN_INTERRUPTED_CONTINUE_PROMPT,
    turnId: 'turn-6',
    turnInterruptedContinuation: true,
  },
  answer('turn-6', 'Nothing was pushed twice. Continuing.'),
  {
    role: 'user',
    content: 'Continue the task from where it stopped.',
    turnId: 'turn-7',
    stationMemoryContinuation: true,
  },
  answer('turn-7', 'Back on the last step.'),
  {
    notice:
      '**The engine stopped responding.**\n\nYour message was kept. Send it again when you are ready.',
    event: 'error',
    action: 'Send again',
  },
  answer('turn-8', 'Here again.'),
  {
    notice: TURN_ENGINE_ENDED_MESSAGE,
    event: 'interrupted',
    action: 'Continue',
  },
];

/** The marker kinds `ROWS` draws, top to bottom (a model change leads). */
const KINDS = [
  'model',
  'event',
  'event',
  'context',
  'engine',
  'note',
  'note',
  'interrupted',
  'continued',
  'continued',
  'interrupted',
];
const PILLS = [
  'Model: GPT 6.3 Astra →  to GPT 6.3 Astra Mini',
  'Context compacted',
  'Rewound to an earlier prompt',
  'Fresh context',
  'Switched to Code reviewer · Codex · GPT 5',
  'User switched to dark mode',
  'Scheduled check-back',
  'Station restarted while this was running',
  'Continued after restart',
  'Continued after running out of memory',
  'The agent stopped while this was running',
];

const userMessageHook = APPEARANCE_HOOKS.find(
  (hook) => hook.id === 'user-message',
)!.selector;

/**
 * Wait until every finite animation has ended, so a geometry read never sees a
 * row part-way through its entry slide. Reduced motion only shortens such an
 * animation: until its first frame has passed the row is still drawn at the
 * start position.
 */
async function finishEntryAnimations(page: Page) {
  await page.evaluate(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !==
            Number.POSITIVE_INFINITY,
        )
        .map((animation) => animation.finished),
    );
  });
}

/**
 * Mount the rows as the dock lists them. `virtual` wraps each in the
 * virtualizer's row element with no container gap, where a row's own margin
 * is the only spacing.
 */
async function transcriptFixture(width: number, virtual = false) {
  const fixture = await scrollBrowserFixture(
    `
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from './src-ui/src/app-shell/chat-workspace-preview';
    import { MessageBubble } from './src-ui/src/components/chat/MessageBubble';
    import { SystemEventMessage } from './src-ui/src/components/chat/SystemEventMessage';
    import { ModelChangeMarker } from './src-ui/src/components/chat/TranscriptChangeMarker';
    import { PreviewProvider } from './src-ui/src/contexts/PreviewContext';

    const rows = ${JSON.stringify(ROWS)};
    const virtual = ${virtual};
    const agents = [{ slug: 'codex', name: 'Code reviewer', engineDisplayName: 'Codex', engineId: 'codex', execution: { agentConnectionId: 'codex-private-id' } }];
    const article = (msg, idx) => (
      <article className="chat-message-anchor" key={idx}>
        {msg.notice ? (
          <SystemEventMessage content={msg.notice} messageKey={String(idx)}
            event={msg.event}
            action={msg.action ? { label: msg.action, onClick() {} } : undefined} />
        ) : (
          <MessageBubble msg={msg} idx={idx}
            activeSession={{id: 'thread-1', agentSlug: 'agent', messageCount: 99}} agents={agents}
            chatFontSize={14} showReasoning={false}
            onCopy={() => {}} />
        )}
      </article>
    );
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true}}>
          <PreviewProvider>
            <div className="chat-messages" data-surface="transcript" style={{fontSize: 14, overflow: 'visible'}}>
              {virtual ? (
                <div data-testid="virtualized-transcript-spacer">
                  {rows.map((msg, idx) => (
                    <div data-transcript-row={idx} key={idx} style={{display: 'flow-root'}}>
                      {article(msg, idx)}
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  <ModelChangeMarker change={{ from: 'gpt-6.3-astra', to: 'gpt-6.3-astra-mini' }} />
                  {rows.map(article)}
                </>
              )}
            </div>
          </PreviewProvider>
        </ChatWorkspacePreviewContext.Provider>
      </QueryClientProvider>,
    );
    `,
    [shellStubs],
    {
      reducedMotion: 'reduce',
      viewport: { width, height: width < 769 ? 2400 : 2200 },
      ...(width < 769 ? { hasTouch: true, isMobile: true } : {}),
    },
  );
  await fixture.page.addStyleTag({ content: appCss() });
  for (const sheet of [
    'chat/MessageActionBar',
    'chat/TranscriptChangeMarker',
    'chat/ConversationHandoff',
    'DisclosureToggle',
    'ResponsiveDialogSurface',
  ]) {
    await fixture.page.addStyleTag({
      path: resolve(import.meta.dirname, '../components', `${sheet}.css`),
    });
  }
  await fixture.page.locator('.message.assistant p').last().waitFor();
  await finishEntryAnimations(fixture.page);
  return fixture;
}

async function evidence(page: Page, name: string) {
  const dir = process.env.STATION_UI_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({
    path: resolve(dir, `${name}.png`),
    animations: 'disabled',
  });
}

/** WCAG contrast of an element's text on the surface behind it. */
function textContrast(locator: Locator) {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const rgba = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const luminance = ([r, g, b]: number[]) =>
      [r, g, b]
        .map((value) => value! / 255)
        .map((value) =>
          value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
        )
        .reduce(
          (sum, value, at) => sum + value * [0.2126, 0.7152, 0.0722][at]!,
          0,
        );
    let surface: Element | null = element;
    let fill = [0, 0, 0, 0];
    while (surface && fill[3] !== 255) {
      fill = rgba(getComputedStyle(surface).backgroundColor);
      surface = surface.parentElement;
    }
    const [light, dark] = [
      luminance(rgba(getComputedStyle(element).color)),
      luminance(fill),
    ].sort((a, b) => b - a);
    return (light! + 0.05) / (dark! + 0.05);
  });
}

/**
 * The transcript's rows as boxes, top to bottom: each marker with its pill
 * and rule, and each message or card as one block.
 */
function readRows(page: Page) {
  return page.evaluate((hook) => {
    const box = (element: Element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const column = box(document.querySelector('.message.assistant p')!);
    const blocks = [
      ...document.querySelectorAll(
        '.transcript-change, .message-row, .message.system-event',
      ),
    ].filter((element) => !element.parentElement?.closest('.message-row'));
    return {
      column,
      overflow: document.documentElement.scrollWidth - innerWidth,
      rows: blocks.map((element) => {
        const marker = element.classList.contains('transcript-change');
        const pill = element.querySelector('.transcript-change__pill');
        const rule = element.querySelector('.transcript-change__rule');
        const mark = pill?.querySelector('.transcript-change__station-mark');
        const words = document.createRange();
        if (pill) words.selectNodeContents(pill);
        if (mark) words.setStartAfter(mark);
        const lines = mark ? [...words.getClientRects()] : [];
        return {
          kind: marker
            ? /transcript-change--(\w+)/.exec(element.className)![1]!
            : element.classList.contains('system-event')
              ? 'card'
              : 'message',
          box: box(element),
          pill: pill ? box(pill) : undefined,
          pillText: pill?.textContent ?? undefined,
          // Station's own pills: how many lines the words take, and how far
          // from its mark the first one begins.
          lines: new Set(lines.map(({ top }) => Math.round(top))).size,
          markGap: mark
            ? lines[0]!.left - mark.getBoundingClientRect().right
            : undefined,
          rule: rule ? getComputedStyle(rule).visibility : undefined,
          stationMarks: element.querySelectorAll(
            '.transcript-change__pill > .transcript-change__station-mark',
          ).length,
          fill: getComputedStyle(element).backgroundColor,
          // Nothing in or around a marker is the person's message.
          personHooks:
            element.querySelectorAll(`${hook}, .message.user`).length +
            (element.closest(`${hook}, .message.user, .message-row--user`)
              ? 1
              : 0),
          buttons: [...element.querySelectorAll('button')].map(
            (button) => button.textContent ?? '',
          ),
        };
      }),
    };
  }, userMessageHook);
}

type Rows = Awaited<ReturnType<typeof readRows>>['rows'];

/** Runs of adjacent markers, each with the block above and below it. */
function markerGroups(rows: Rows) {
  const groups: Array<{
    above?: Rows[number];
    run: Rows;
    below?: Rows[number];
  }> = [];
  rows.forEach((row, index) => {
    if (row.kind === 'message' || row.kind === 'card') return;
    const previous = rows[index - 1];
    const last = groups.at(-1);
    if (last && previous && last.run.at(-1) === previous) last.run.push(row);
    else groups.push({ above: previous, run: [row] });
  });
  for (const group of groups)
    group.below = rows[rows.indexOf(group.run.at(-1)!) + 1];
  return groups;
}

test.each([390, 1440])(
  'Station’s own rows are one marker family beside the person’s bubble and the replies at %ipx',
  async (width) => {
    const { browser, page, errors } = await transcriptFixture(width);
    try {
      for (const theme of ['dark', 'light', 'custom']) {
        // A custom appearance is a palette over a theme: slate and copper.
        const palette =
          theme === 'custom'
            ? await page.addStyleTag({
                content:
                  ':root { --k-bg: #14161a; --k-panel: #1a212c; --k-line: #33404f; --k-text: #e8e3da; --k-text-muted: #a9b3c1; --k-brand: #d98a4e; --accent-primary: #d98a4e; --text-on-accent: #1b1308; }',
              })
            : undefined;
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme =
            mode === 'custom' ? 'dark' : mode;
        }, theme);
        const mode = `${width}px, ${theme}`;
        const { rows, column, overflow } = await readRows(page);
        const markers = rows.filter(
          (row) => row.kind !== 'message' && row.kind !== 'card',
        );
        expect(
          markers.map((row) => row.kind),
          mode,
        ).toEqual(KINDS);
        expect(
          markers.map((row) => row.pillText),
          mode,
        ).toEqual(PILLS);
        // Only the person's own first message is a bubble, and the only
        // thing a theme can paint as theirs.
        expect(await page.locator('.message.user').count(), mode).toBe(1);
        expect(await page.locator(userMessageHook).count(), mode).toBe(1);
        expect(overflow, mode).toBeLessThanOrEqual(0);

        for (const marker of markers) {
          const name = `${mode}, ${marker.pillText}`;
          expect(marker.personHooks, name).toBe(0);
          // Station's mark leads every pill Station itself wrote; a change
          // of model, context or engine keeps its own lead.
          expect(marker.stationMarks, name).toBe(
            ['model', 'context', 'engine'].includes(marker.kind) ? 0 : 1,
          );
          // Quiet: nothing painted behind the row.
          expect(marker.fill, name).toBe('rgba(0, 0, 0, 0)');
          // The answer's column, with the pill centred in it.
          expect(Math.abs(marker.box.left - column.left), name).toBeLessThan(1);
          expect(Math.abs(marker.box.right - column.right), name).toBeLessThan(
            1,
          );
          const pill = marker.pill!;
          expect(
            Math.abs(
              (pill.left + pill.right) / 2 -
                (marker.box.left + marker.box.right) / 2,
            ),
            name,
          ).toBeLessThanOrEqual(1);
          // One pill height, whatever leads the pill. A sentence may take a
          // second line where a phone is narrow or its text is wide, and
          // Station's mark stays beside its first word.
          const oneLine = markers[0]!.pill!.bottom - markers[0]!.pill!.top;
          if (marker.lines < 2)
            expect(pill.bottom - pill.top, name).toBeCloseTo(oneLine, 0);
          else {
            expect(width, name).toBe(390);
            expect(marker.lines, name).toBe(2);
            expect(pill.bottom - pill.top, name).toBeLessThan(2 * oneLine);
          }
          if (marker.markGap !== undefined) {
            expect(marker.markGap, name).toBeGreaterThanOrEqual(2);
            expect(marker.markGap, name).toBeLessThanOrEqual(8);
          }
        }

        // No block overlaps the next one.
        rows.forEach((row, index) => {
          const next = rows[index + 1];
          if (next)
            expect(
              next.box.top,
              `${mode}, row ${index}`,
            ).toBeGreaterThanOrEqual(row.box.bottom);
        });

        // A marker, or a run of them, sits evenly between its neighbours,
        // and every run in the transcript takes the same space.
        const groups = markerGroups(rows);
        const gaps = groups
          .filter((group) => group.above && group.below)
          .map((group) => ({
            name: group.run.map((row) => row.pillText).join(' + '),
            above: group.run[0]!.box.top - group.above!.box.bottom,
            below: group.below!.box.top - group.run.at(-1)!.box.bottom,
          }));
        expect(gaps.length, mode).toBeGreaterThanOrEqual(5);
        for (const gap of gaps) {
          expect(gap.above, `${mode}, ${gap.name}`).toBeCloseTo(gap.below, 0);
          expect(gap.above, `${mode}, ${gap.name}`).toBeCloseTo(
            gaps[0]!.above,
            0,
          );
        }
        // Adjacent markers are one group: one rule, the next pill a row's
        // gap under it. Compacted + rewound, interrupted + continued.
        const runs = groups.filter((group) => group.run.length > 1);
        expect(
          runs.map((group) => group.run.map((row) => row.kind)),
          mode,
        ).toEqual([
          ['event', 'event'],
          ['interrupted', 'continued'],
        ]);
        for (const { run } of runs) {
          expect(run[0]!.rule, mode).toBe('visible');
          expect(run[1]!.rule, mode).toBe('hidden');
          expect(run[1]!.box.top - run[0]!.box.bottom, mode).toBeCloseTo(16, 0);
        }
        for (const group of groups.filter((entry) => entry.run.length === 1))
          expect(group.run[0]!.rule, mode).toBe('visible');

        // Markers ask nothing of the person: the only buttons are the
        // folded-detail toggles and Continue on the latest interruption.
        expect(
          markers.map((row) => row.buttons),
          mode,
        ).toEqual([
          [],
          [],
          [],
          [],
          ['What carried and reset'],
          [],
          ['Station sent the agent the note it scheduled'],
          [],
          ['Station asked the agent to check its work first'],
          ['Station asked the agent to pick up where it stopped'],
          ['Continue'],
        ]);
        // The failed turn is a card with its recovery, not a marker.
        const card = rows.find((row) => row.kind === 'card')!;
        expect(card.buttons, mode).toEqual(['Send again']);
        expect(card.fill, mode).not.toBe('rgba(0, 0, 0, 0)');
        expect(
          await textContrast(page.locator('.system-event p').last()),
          mode,
        ).toBeGreaterThanOrEqual(4.5);

        for (const part of [
          '.transcript-change__pill',
          '.transcript-change__note',
          '.transcript-change__toggle',
        ])
          for (const element of await page.locator(part).all())
            expect(
              await textContrast(element),
              `${mode}, ${part} ${await element.textContent()}`,
            ).toBeGreaterThanOrEqual(4.5);
        await evidence(page, `rows-${width}-${theme}`);
        await palette?.evaluate((style) =>
          style.parentNode?.removeChild(style),
        );
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each([390, 1440])(
  'a marker’s detail folds behind the shared chevron control at %ipx',
  async (width) => {
    const { browser, page, errors } = await transcriptFixture(width);
    try {
      const marker = page.locator('.transcript-change--continued').first();
      const toggle = marker.getByRole('button', {
        name: 'Station asked the agent to check its work first',
      });
      const prompt = marker.getByText('Station restarted while', {
        exact: false,
      });
      expect(await toggle.getAttribute('aria-expanded')).toBe('false');
      expect(await prompt.count()).toBe(0);
      // No browser disclosure triangle anywhere in the family: the app's
      // chevron, which turns when the detail opens.
      expect(await page.locator('.transcript-change details').count()).toBe(0);
      const caret = toggle.locator('.disclosure-toggle__caret');
      const closed = await caret.evaluate(
        (element) => getComputedStyle(element).transform,
      );
      for (const control of await page
        .locator('.transcript-change button')
        .all()) {
        const { height } = (await control.boundingBox())!;
        // A finger-sized target on a phone; text height with a mouse.
        if (width === 390)
          expect(
            height,
            (await control.textContent()) ?? undefined,
          ).toBeGreaterThanOrEqual(44);
      }
      // With a mouse, Continue is the shared small button, not a text line.
      if (width === 1440)
        expect(
          (await page
            .locator('.transcript-change__action button')
            .boundingBox())!.height,
        ).toBeGreaterThanOrEqual(24);
      // Keyboard focus is drawn.
      await page.keyboard.press('Tab');
      await toggle.focus();
      const ring = await toggle.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          visible: element.matches(':focus-visible'),
          style: style.outlineStyle,
          width: Number.parseFloat(style.outlineWidth),
        };
      });
      expect(ring).toEqual({ visible: true, style: 'solid', width: 2 });

      await page.keyboard.press('Enter');
      await prompt.waitFor({ state: 'visible', timeout: 3_000 });
      expect(await toggle.getAttribute('aria-expanded')).toBe('true');
      expect(
        await caret.evaluate((element) => getComputedStyle(element).transform),
      ).not.toBe(closed);
      // The prompt's commands read as code, as they would in a message.
      await marker.locator('code', { hasText: 'git status' }).waitFor();
      const detail = marker.locator('.transcript-change__detail');
      for (const theme of ['dark', 'light']) {
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        expect(await textContrast(detail), theme).toBeGreaterThanOrEqual(4.5);
      }
      const fit = await detail.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        const column = document
          .querySelector('.message.assistant p')!
          .getBoundingClientRect();
        return {
          left: left - column.left,
          right: right - column.right,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(Math.abs(fit.left)).toBeLessThan(1);
      expect(Math.abs(fit.right)).toBeLessThan(1);
      expect(fit.overflow).toBeLessThanOrEqual(0);
      // The switch's lists open the same way.
      await page
        .getByRole('button', { name: 'What carried and reset' })
        .click();
      await page.getByText('Carried', { exact: true }).waitFor();
      await evidence(page, `rows-open-${width}-light`);
      await toggle.click();
      expect(await prompt.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each([390, 1440])(
  'markers keep the same space in a virtualized transcript at %ipx',
  async (width) => {
    const { browser, page, errors } = await transcriptFixture(width, true);
    try {
      const { rows } = await readRows(page);
      const groups = markerGroups(rows);
      const gaps = groups
        .filter((group) => group.above && group.below)
        .map((group) => ({
          name: group.run.map((row) => row.pillText).join(' + '),
          above: group.run[0]!.box.top - group.above!.box.bottom,
          below: group.below!.box.top - group.run.at(-1)!.box.bottom,
        }));
      expect(gaps.length).toBeGreaterThanOrEqual(5);
      for (const gap of gaps) {
        expect(gap.above, gap.name).toBeCloseTo(gap.below, 0);
        expect(gap.above, gap.name).toBeCloseTo(gaps[0]!.above, 0);
      }
      const runs = groups.filter((group) => group.run.length > 1);
      expect(runs).toHaveLength(2);
      for (const { run } of runs) {
        expect(run[0]!.rule).toBe('visible');
        expect(run[1]!.rule).toBe('hidden');
        expect(run[1]!.box.top - run[0]!.box.bottom).toBeCloseTo(16, 0);
      }
      await evidence(page, `rows-virtualized-${width}-dark`);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
