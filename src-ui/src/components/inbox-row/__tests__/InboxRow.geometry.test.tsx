/**
 * @vitest-environment jsdom
 *
 * #3043 acceptance: "Row height is constant on hover (measured in a real
 * render)", and the action targets reach the 44px floor without a media
 * query deciding who gets it.
 *
 * jsdom computes no layout and matches no `:hover`, so this renders the real
 * dock panel and the real mobile sheet, puts that markup into Chromium with
 * the cascade-resolved stylesheets, and measures: every row before and while
 * the pointer is over it, the invisible hit area of each revealed action,
 * which rows animate (with and without reduced motion), and the
 * always-visible touch actions at a phone viewport.
 */

import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render as renderUI,
  screen,
  within,
} from '@testing-library/react';
import { createRef, type ReactElement } from 'react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../../../tests/helpers/hit-target-audit';
import {
  MIN_TOUCH_TARGET_PX,
  minimumMeasuredSize,
} from '../../../../../tests/helpers/touch-target';
import { KeyboardShortcutsProvider } from '../../../contexts/KeyboardShortcutsContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { writeSnooze } from '../../../utils/activity-snooze-store';
import { loadHomeTaskStatus } from '../../../views/home/home-task-status-loader';
import {
  buildHomeWorkItems,
  type HomeWorkItem,
} from '../../../views/home/home-view-model';
import {
  buildWorkFacts,
  type WorkFactsById,
} from '../../../views/home/work-facts';
import { SubagentTranscriptCard } from '../../chat/SubagentTranscriptCard';
import { ChatDockInboxPanel } from '../../chat-dock/ChatDockInboxPanel';
import { InboxRow } from '../../chat-dock/ChatDockInboxRows';
import { ChatDockMobileHeader } from '../../chat-dock/ChatDockMobileHeader';
import { MobileInboxPanel } from '../../chat-dock/MobileInboxPanel';
import { snoozeChoices } from '../snooze-presets';

// Scope for Chats now reads Projects through the shared query boundary.
function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderUI(
    <QueryClientProvider client={client}>
      <KeyboardShortcutsProvider>{ui}</KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
}

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../');
const css = [
  '../../../index.css',
  '../../control-surfaces.css',
  '../../chat/chat.css',
  '../../ActionOverflowMenu.css',
  '../../DisclosureToggle.css',
  '../../header/HeaderMenu.css',
  '../WorkGroupLabel.css',
  '../../chat-dock/ChatDockInboxPanel.css',
  '../../chat-dock/ChatDockHeader.css',
  '../../chat-dock/ChatListBar.css',
  '../../NewChatAction.css',
  '../../chat-dock/MobileInboxPanel.css',
  '../../chat-dock/ChatInboxHoverCard.css',
  '../../chat-dock/ChatWorkspaceLists.css',
  '../../icons/BrandIcon.css',
  '../../icons/ProjectIcon.css',
  '../../StationRunLabel.css',
  '../InboxRow.css',
  '../ChatRowCorners.css',
  '../../pull-requests/LinkedPullRequestMark.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

// The Details sheet's on-demand reads need a connection scope; with none
// they stay disabled, which is all the sheet's geometry needs of them.
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => null,
}));

const NOW = Date.parse('2026-09-30T10:01:15.000Z');

function item(over: Partial<HomeWorkItem> & { id: string }): HomeWorkItem {
  return {
    kind: 'chat',
    kindLabel: 'Direct chat',
    title: `${over.id} with a title long enough that it has to be truncated in a rail`,
    projectLabel: 'station',
    projectSlug: 'station',
    agentLabel: 'Claude Code',
    modelLabel: 'Opus',
    updatedAt: NOW - 120_000,
    lifecycleLabel: 'Ready',
    chatSessionId: over.id,
    ...over,
  };
}

/** One row per shape whose height could differ: with and without a chip
 *  line, a long detail, a ticking duration, and both slim groups. */
const ITEMS: HomeWorkItem[] = [
  item({
    id: 'approval',
    lifecycleLabel: 'Needs attention',
    environmentLabel: 'a-remote-machine-name-long-enough-to-truncate-in-a-rail',
  }),
  item({ id: 'running', lifecycleLabel: 'Running' }),
  item({
    id: 'idle',
    environmentLabel: 'home-media',
    receivedAgentMessage: 'From Codex',
  }),
  item({
    id: 'failed',
    lifecycleLabel: 'Failed',
    failureNotice:
      'The engine reported an error that is far too long to fit on one line of a narrow inbox rail.',
  }),
  item({ id: 'snoozed' }),
  item({
    id: 'earlier',
    lifecycleLabel: 'Completed',
    updatedAt: NOW - 3 * 3_600_000,
  }),
];

const FACTS: WorkFactsById = new Map([
  ['approval', { attention: 'approval' }],
  [
    'running',
    {
      activity: { turnStartedAt: '2026-09-30T10:00:03.000Z', toolName: 'Bash' },
    },
  ],
]);

function page(markup: string): string {
  return `<!doctype html><html data-theme="dark"><head><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${css}</style></head><body>${markup}</body></html>`;
}

function seed() {
  localStorage.clear();
  writeSnooze('snoozed', NOW + 3_600_000, NOW);
}

type RowFixture = {
  items: HomeWorkItem[];
  facts: WorkFactsById;
};

/** Pass `accents` to paint the rows' project swatches, `icons` their icons. */
/** The finished work comes twenty rows at a time. */
function showEveryPage(): void {
  const next = () =>
    screen.queryAllByRole('button', {
      name: 'Show more earlier chats and tasks',
    })[0];
  for (let button = next(); button; button = next()) fireEvent.click(button);
}

function panelMarkup(
  accents?: ReadonlyMap<string, string>,
  icons?: ReadonlyMap<string, string>,
  work: RowFixture = { items: ITEMS, facts: FACTS },
): string {
  seed();
  const { container, unmount } = render(
    <ChatDockInboxPanel
      projectAccentBySlug={accents}
      projectIconBySlug={icons}
      items={work.items}
      activeChatSessionId={null}
      openChatSessionIds={ITEMS.map((entry) => entry.id)}
      onFocusChat={vi.fn()}
      onOpenConversation={vi.fn()}
      onOpenSession={vi.fn()}
      onCloseChat={vi.fn()}
      now={NOW}
      workFacts={work.facts}
    />,
  );
  // Expand the two collapsed sections the way a user does, so their rows are
  // in the measured markup.
  for (const name of [/^Snoozed/, /^(Settled|Earlier)/]) {
    const toggle = screen.queryByRole('button', { name });
    if (toggle?.getAttribute('aria-expanded') === 'false')
      fireEvent.click(toggle);
  }
  showEveryPage();
  const markup = `<div style="display:flex;height:900px">${container.innerHTML}</div>`;
  unmount();
  return markup;
}

function sheetMarkup(
  accents?: ReadonlyMap<string, string>,
  icons?: ReadonlyMap<string, string>,
  work: RowFixture = { items: ITEMS, facts: FACTS },
  searchVisible = false,
): string {
  seed();
  const { unmount } = render(
    <MobileInboxPanel
      projectAccentBySlug={accents}
      projectIconBySlug={icons}
      open
      tasks={work.items}
      activeChatSessionId={null}
      triggerRef={createRef<HTMLButtonElement>()}
      onClose={vi.fn()}
      onFocusChat={vi.fn()}
      onOpenConversation={vi.fn()}
      onOpenSession={vi.fn()}
      onCloseChat={vi.fn()}
      now={NOW}
      workFacts={work.facts}
    />,
  );
  for (const name of [/^Snoozed/, /^(Settled|Earlier)/]) {
    const toggle = screen.queryByRole('button', { name });
    if (toggle?.getAttribute('aria-expanded') === 'false')
      fireEvent.click(toggle);
  }
  showEveryPage();
  if (searchVisible)
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
  const markup = document.body.innerHTML;
  unmount();
  return markup;
}

/**
 * The panel plays a short entrance (a translate), and a transform in flight
 * moves every descendant's measured box. Wait for the finite animations to
 * finish. The status marks must stay still in either motion setting.
 */
async function settle(pg: import('@playwright/test').Page): Promise<void> {
  await pg.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !==
            Number.POSITIVE_INFINITY,
        )
        .map((animation) => animation.finished),
    ),
  );
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

// Durable Tasks are worded by a derivation Home loads once Tasks arrive
// (`home-task-status-loader.test.tsx` covers that wait); these tests read
// the loaded wording.
beforeAll(async () => {
  await loadHomeTaskStatus();
});

describe.skipIf(!chromiumAvailable)('inbox row geometry (#3043)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(() => cleanup());

  test('Row details survives a storage reload and follows Chats from desktop to phone', () => {
    const work = [item({ id: 'choice', executionProviders: ['codex'] })];
    const props = {
      activeChatSessionId: null,
      openChatSessionIds: [],
      onFocusChat: vi.fn(),
      onOpenConversation: vi.fn(),
      onOpenSession: vi.fn(),
      onCloseChat: vi.fn(),
      now: NOW,
    };
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
    const desktop = <ChatDockInboxPanel {...props} items={work} />;
    const open = render(desktop);
    const row = screen.getByTestId('inbox-row');
    expect(within(row).getByTestId('identity-marks').title).toContain(
      'Ran on Codex',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Filter chats' }));
    fireEvent.click(
      screen.getByRole('menuitemcheckbox', { name: 'Engine', checked: true }),
    );
    expect(within(row).queryByTestId('identity-marks')).toBeNull();
    open.unmount();
    deviceSettingsStore.reloadFromStorage();
    const phone = render(
      <MobileInboxPanel
        {...props}
        open
        tasks={work}
        triggerRef={createRef()}
        onClose={vi.fn()}
      />,
    );
    expect(
      within(screen.getByTestId('inbox-row')).queryByTestId('identity-marks'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Chats' }));
    expect(
      screen.getByRole('menuitemcheckbox', { name: 'Engine', checked: false }),
    ).toBeTruthy();
    phone.unmount();
    deviceSettingsStore.reset('chatRowDetails');
  });

  test.each([false, true])(
    'a long project yields to a short Station name in the Inbox rail (task %s)',
    async (task) => {
      const work = item({
        id: 'remote',
        environmentLabel: 'Receiver',
        environmentId: 'receiver',
        ...(task && {
          chatSessionId: undefined,
          orchestrationThreadId: 'task-record',
          delegationEnvironmentKind: 'peer' as const,
        }),
        projectLabel: 'A project name too wide to share the rail',
        lifecycleLabel: 'Running',
      });
      const pg = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        await pg.setContent(
          page(
            panelMarkup(undefined, undefined, {
              items: [work],
              facts: new Map(),
            }),
          ),
        );
        await settle(pg);
        const name = pg.locator('.chat-row__differences .chat-row__fact bdi');
        expect(await name.textContent()).toBe('Receiver');
        expect(
          await name.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      } finally {
        await pg.close();
      }
    },
  );

  /** Chats that differ in all a row can say beside its name. */
  function factWork(): RowFixture & { finished: HomeWorkItem } {
    const branch = 'feature/refined-status';
    const finished = item({
      id: 'reference',
      lifecycleLabel: 'Completed',
      title:
        'A long chat title that has enough words to extend past the width of a phone chat row',
      executionProviders: ['codex'],
    });
    const matching = item({ id: 'matching', executionProviders: ['codex'] });
    const remote = item({
      id: 'remote',
      environmentLabel: 'Mac mini',
      environmentId: 'mac-mini',
      lifecycleLabel: 'Failed',
      failureNotice: 'Codex signed out',
      executionProviders: ['codex'],
    });
    const running = item({
      id: 'active',
      lifecycleLabel: 'Running',
      executionProviders: ['codex'],
    });
    const reference = {
      provider: 'github',
      host: 'github.com',
      repository: { owner: 'kontourai', name: 'station' },
      ref: '278',
      source: 'explicit',
      observedAt: new Date(NOW).toISOString(),
      status: {
        state: 'current',
        title: 'Improve the display',
        pullRequestState: 'MERGED',
      },
    } as const;
    const diffStat = {
      insertions: 1,
      deletions: 0,
      files: 1,
      baseRef: 'origin/main',
      observedAt: reference.observedAt,
    };
    return {
      finished,
      items: [finished, matching, remote, running],
      facts: new Map([
        [
          finished.id,
          {
            chatBinding: {
              version: 1,
              environmentId: 'studio',
              stationName: 'Mac Studio',
              affinity: { kind: 'host' },
            },
            pullRequests: [reference],
            observedWorkspace: { branch, diffStat },
          },
        ],
        [matching.id, { observedWorkspace: { branch: 'main', diffStat } }],
        [
          running.id,
          {
            activity: {
              childWorkCount: 2,
              turnStartedAt: new Date(NOW - 12 * 60_000).toISOString(),
            },
          },
        ],
      ]),
    };
  }

  test('a phone chat uses all four corners and wraps its title to two lines', async () => {
    const work = factWork();
    const { finished } = work;
    const branch = 'feature/refined-status';
    deviceSettingsStore.reset('chatRowDetails');
    const pg = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      const markup = sheetMarkup(undefined, undefined, work);
      for (const theme of ['dark', 'light']) {
        await pg.setContent(
          page(markup).replace('data-theme="dark"', `data-theme="${theme}"`),
        );
        await settle(pg);
        const row = pg
          .getByTestId('inbox-row')
          .filter({ hasText: finished.title });
        const box = async (selector: string) => {
          const result = await row.locator(selector).boundingBox();
          if (!result) throw new Error(`Missing visible ${selector}`);
          return result;
        };
        const project = await box('.inbox-row__project-line');
        const status = await box('.chat-row__timing');
        const title = await box('.inbox-row__title');
        const differences = await box('.chat-row__differences');
        const right = await box('.chat-row__right');
        // A card is as tall as its lines need, and no less than a finger does.
        const open = await box('.inbox-row__open');
        expect(open.height).toBeGreaterThanOrEqual(44);
        expect(project.y - open.y).toBeLessThan(12);
        expect(project.x + project.width).toBeLessThan(status.x);
        expect(project.y + project.height).toBeLessThanOrEqual(title.y);
        expect(status.y + status.height).toBeLessThanOrEqual(title.y);
        expect(title.x).toBeCloseTo(project.x, 0);
        // The agent stands after the time; the name has the whole line below.
        const agent = await box('.chat-row__agent');
        expect(agent.x).toBeGreaterThanOrEqual(status.x + status.width);
        expect(agent.y + agent.height / 2).toBeCloseTo(
          status.y + status.height / 2,
          0,
        );
        expect(title.x + title.width).toBeCloseTo(agent.x + agent.width, 0);
        expect(title.y + title.height).toBeLessThanOrEqual(differences.y);
        expect(title.y + title.height).toBeLessThanOrEqual(right.y);
        expect(differences.x + differences.width).toBeLessThanOrEqual(right.x);
        expect(await row.getByText(branch, { exact: true }).count()).toBe(1);
        expect(
          await row
            .locator('.chat-row__differences')
            .getByText('Mac Studio')
            .isVisible(),
        ).toBe(true);
        expect(await pg.getByText('main', { exact: true }).count()).toBe(0);
        const remoteDifferences = pg
          .getByTestId('inbox-row')
          .filter({ hasText: 'remote with a title' })
          .locator('.chat-row__differences');
        expect(
          await remoteDifferences
            .getByText('Mac mini', { exact: true })
            .count(),
        ).toBe(1);
        expect(
          await remoteDifferences
            .getByText('Codex signed out', { exact: true })
            .count(),
        ).toBe(1);
        expect(
          await pg.getByRole('img', { name: '2 subagents' }).isVisible(),
        ).toBe(true);
        expect(
          await row
            .locator('.linked-pr-mark__glyph:visible')
            .evaluate((glyph) => getComputedStyle(glyph).color),
        ).toBe(theme === 'dark' ? 'rgb(164, 117, 249)' : 'rgb(130, 80, 223)');
        const titleLines = await row
          .locator('.inbox-row__title-text')
          .evaluate(
            (element) =>
              element.clientHeight /
              Number.parseFloat(getComputedStyle(element).lineHeight),
          );
        expect(titleLines).toBeCloseTo(2, 1);
        const evidence = process.env.STATION_UI_EVIDENCE_DIR;
        if (evidence)
          await pg.screenshot({
            path: `${evidence}/chat-rows-390-${theme}.png`,
          });
      }
    } finally {
      await pg.close();
    }
  });

  test('every chat and Task in the desktop list has the same lines: Project, state, time and who works in it, then the name', async () => {
    const work = factWork();
    const old = item({
      id: 'old',
      lifecycleLabel: 'Completed',
      updatedAt: Date.parse('2025-03-12T10:00:00.000Z'),
      projectLabel: 'A project name too long to fit beside anything else',
      executionProviders: ['codex'],
    });
    const task = item({
      id: 'task',
      kind: 'task',
      kindLabel: 'Task · To do',
      agentLabel: 'Task',
      taskSessionId: 'task-session',
    });
    work.items = [...work.items, old, task];
    deviceSettingsStore.reset('chatRowDetails');
    // The pull request's button loads on its own. Once loaded it is shared.
    seed();
    const { unmount } = render(
      <ChatDockInboxPanel
        items={work.items}
        activeChatSessionId={null}
        openChatSessionIds={[]}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
        workFacts={work.facts}
      />,
    );
    await screen.findByRole(
      'button',
      { name: /^Open pull request/ },
      { timeout: 8000 },
    );
    unmount();
    const pg = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      await pg.setContent(page(panelMarkup(undefined, undefined, work)));
      await settle(pg);
      const rows = await pg
        .locator('.chat-dock-inbox .inbox-row')
        .evaluateAll((elements) =>
          elements.map((row) => {
            const box = (selector: string) => {
              const found = row.querySelector(selector);
              if (!found) return null;
              const { left, right, top, bottom } =
                found.getBoundingClientRect();
              return { left, right, top, bottom };
            };
            return {
              id: row.getAttribute('data-row-key'),
              chatRow: row.classList.contains('chat-row'),
              project: box('.inbox-row__project-line')!,
              timing: box('.chat-row__timing')!,
              name: box('.inbox-row__title')!,
              agent: box('.chat-row__agent'),
              facts: box('.chat-row__right:not(:empty)'),
              // A chat is known by its name, so that is read first.
              first: row
                .querySelector('.inbox-row__open')!
                .textContent!.replace(/^Open task /, ''),
              title: row.querySelector('.inbox-row__title-text')!.textContent!,
            };
          }),
        );
      expect(rows.map(({ id }) => id).sort()).toEqual(
        work.items.map(({ id }) => id).sort(),
      );
      const agents = rows.filter(({ agent }) => agent);
      // Every chat has a mark; the Task nobody is assigned to has none.
      expect(agents.length).toBe(work.items.length - 1);
      expect(rows.find(({ id }) => id === 'task')!.agent).toBeNull();
      for (const row of rows) {
        expect(row.chatRow, `${row.id} row`).toBe(true);
        expect(row.first.startsWith(row.title), `${row.id} is read`).toBe(true);
        expect(row.name.left, `${row.id} edge`).toBeCloseTo(
          rows[0].name.left,
          0,
        );
        expect(row.project.right).toBeLessThanOrEqual(row.timing.left);
        expect(row.timing.bottom, `${row.id} lines`).toBeLessThanOrEqual(
          row.name.top + 1,
        );
        if (row.agent) {
          expect(row.timing.right).toBeLessThanOrEqual(row.agent.left);
          expect(row.agent.right, `${row.id} agent's edge`).toBeCloseTo(
            agents[0].agent!.right,
            0,
          );
        }
        // The times stand in one column too, also beside a row with no agent.
        expect(row.timing.right, `${row.id} time's edge`).toBeCloseTo(
          rows[0].timing.right,
          0,
        );
        if (row.facts)
          expect(row.facts.top, `${row.id} facts`).toBeGreaterThanOrEqual(
            row.name.bottom - 1,
          );
      }
      expect(rows.some(({ facts }) => facts)).toBe(true);
      // A pull request is one of the facts: on their line, without a box.
      const chip = await pg
        .locator('.chat-row__right .inbox-row__chip')
        .first()
        .evaluate((element) => {
          const { top, bottom } = element.getBoundingClientRect();
          const line = element
            .closest('.chat-row__right')!
            .getBoundingClientRect();
          return {
            background: getComputedStyle(element).backgroundColor,
            off: Math.abs((top + bottom) / 2 - (line.top + line.bottom) / 2),
          };
        });
      expect(chip.background).toBe('rgba(0, 0, 0, 0)');
      expect(chip.off).toBeLessThan(1);
    } finally {
      await pg.close();
    }
  });

  test.each([
    { host: 'the dock on the desktop', width: 1440, touch: false },
    { host: 'the phone', width: 390, touch: true },
  ])(
    '$host says every state in a word but Working and Idle, and what its heading says, and cuts nothing off',
    async ({ host, width, touch }) => {
      deviceSettingsStore.reset('chatRowDetails');
      deviceSettingsStore.update('chatRowDetails', (current) => ({
        ...current,
        engine: false,
      }));
      const items = [
        ...ITEMS.filter(({ id }) => id !== 'snoozed'),
        item({ id: 'draft', lifecycleLabel: 'Draft' }),
        item({ id: 'unread', unread: true, readVersion: 1 }),
      ];
      const work = { items, facts: FACTS };
      const pg = await browser.newPage({
        viewport: { width, height: 900 },
        hasTouch: touch,
        isMobile: touch,
      });
      try {
        await pg.setContent(
          page(
            touch
              ? sheetMarkup(undefined, undefined, work)
              : panelMarkup(undefined, undefined, work),
          ),
        );
        await settle(pg);
        const rows = await pg
          .locator('.inbox-row.chat-row')
          .evaluateAll((elements) =>
            elements.map((row) => {
              const box = (element: Element) => {
                const { left, right, top, bottom } =
                  element.getBoundingClientRect();
                return { left, right, top, bottom, width: right - left };
              };
              const status = row.querySelector(
                '[data-testid="inbox-row-status"]',
              )!;
              const word = status.lastElementChild as HTMLElement;
              const title = row.querySelector('.inbox-row__title')!;
              const dot = getComputedStyle(title, '::before');
              const clip = getComputedStyle(row).clipPath;
              return {
                key: row.getAttribute('data-row-key'),
                rung: row.getAttribute('data-status-rung'),
                word: word.textContent,
                shown: box(word).width > 4,
                cut: word.scrollWidth - word.clientWidth,
                mark: box(status.firstElementChild!).width,
                status: box(status).width,
                row: box(row),
                open: box(row.querySelector('.inbox-row__open')!),
                title: box(title),
                timing: box(row.querySelector('.chat-row__timing')!),
                project: box(row.querySelector('.inbox-row__project')!).width,
                more: !!row.querySelector(
                  '.chat-row__differences, .chat-row__right:not(:empty)',
                ),
                // How far out the row's own edge lets the dot be drawn.
                beside: clip.startsWith('inset(')
                  ? -Number.parseFloat(clip.split(' ')[3]!)
                  : Number.POSITIVE_INFINITY,
                dot:
                  row.hasAttribute('data-unread') && dot.content !== 'none'
                    ? box(title).left + Number.parseFloat(dot.left)
                    : null,
              };
            }),
          );
        expect(rows, host).toHaveLength(items.length);
        const words = Object.fromEntries(
          rows.map(({ key, word, shown }) => [key, shown ? word : null]),
        );
        expect(words).toEqual({
          // "Needs you" stands over it; the row says what it needs.
          approval: 'Needs approval',
          running: null,
          idle: null,
          failed: 'Failed',
          earlier: null,
          draft: 'Draft',
          unread: null,
        });
        for (const row of rows) {
          expect(row.word, `${row.key} is said`).toBeTruthy();
          if (row.shown) expect(row.cut, `${row.key} word`).toBeLessThan(1);
          expect(row.project, `${row.key} Project`).toBeGreaterThan(20);
          if (row.word === 'Idle')
            expect(row.status, `${row.key} dot`).toBeLessThanOrEqual(1);
          else expect(row.mark, `${row.key} mark`).toBeGreaterThan(1);
          expect(row.timing.right, `${row.key} time`).toBeLessThanOrEqual(
            row.open.right,
          );
          expect(row.timing.bottom, `${row.key} lines`).toBeLessThanOrEqual(
            row.title.top + 1,
          );
          // Nothing below the name, so no room is kept for it either.
          if (!row.more && !touch)
            expect(
              row.open.bottom - row.title.bottom,
              `${row.key}`,
            ).toBeLessThan(14);
        }
        const unread = rows.find(({ key }) => key === 'unread')!;
        expect(unread.dot).not.toBeNull();
        expect(unread.dot!).toBeGreaterThanOrEqual(
          unread.row.left - unread.beside,
        );
      } finally {
        await pg.close();
        deviceSettingsStore.reset('chatRowDetails');
      }
    },
  );

  test('a phone draws a chat and a Task as the same row', async () => {
    // A Task as Home builds it, beside a chat of its own.
    const tasks = [
      {
        id: 'task-status',
        projectId: 'station',
        // A list of chats holds a Task once it has a chat.
        sessionId: 'task-status-chat',
        title: 'Check the status page draft',
        description: '',
        createdBy: 'user',
        priority: 'normal' as const,
        status: 'in_progress' as const,
        createdAt: '2026-09-30T10:00:00Z',
        updatedAt: '2026-09-30T10:01:00Z',
      },
    ];
    const items = buildHomeWorkItems({
      chats: {},
      sessions: [],
      agents: [],
      tasks,
      chatItems: [item({ id: 'chat', title: 'Review the rollout checklist' })],
    });
    const work: RowFixture = {
      items,
      facts: buildWorkFacts({ items, tasks }),
    };
    const pg = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      await pg.setContent(page(sheetMarkup(undefined, undefined, work)));
      await settle(pg);
      const type = (title: string) =>
        pg
          .locator('.chat-dock-inbox__row')
          .filter({ hasText: title })
          .evaluate((row) => {
            const size = (selector: string) => {
              const found = row.querySelector(selector);
              return found ? getComputedStyle(found).fontSize : null;
            };
            return {
              phoneChatRow: row.classList.contains('chat-row--phone'),
              title: size('.inbox-row__title-text'),
              project: size('.inbox-row__project'),
            };
          });
      const chat = await type('Review the rollout checklist');
      const task = await type('Check the status page draft');
      expect(chat.phoneChatRow).toBe(true);
      expect(task.phoneChatRow).toBe(true);
      expect(task.title).toBe('14px');
      expect(chat.title).toBe(task.title);
      expect(chat.project).toBe(task.project);
    } finally {
      await pg.close();
    }
  });

  test('the shared search control and hover actions align without custom input chrome', async () => {
    const artifacts = resolve(REPO_ROOT, '.surface/inbox-chat-polish');
    await mkdir(artifacts, { recursive: true });
    for (const width of [390, 1440])
      for (const theme of ['dark', 'light']) {
        const pg = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          await pg.setContent(
            page(
              width === 390
                ? sheetMarkup(undefined, undefined, undefined, true)
                : panelMarkup(),
            ).replace('data-theme="dark"', `data-theme="${theme}"`),
          );
          await settle(pg);
          const search = pg.getByRole('searchbox', {
            name: width === 390 ? 'Search chats and tasks' : 'Search chats',
          });
          // On a computer the field also holds the filter (`ChatListBar`).
          const field =
            width === 390 ? search : pg.locator('.chat-list-bar__field');
          const searchBox = (await field.boundingBox())!;
          expect(searchBox.height).toBeGreaterThanOrEqual(
            minimumMeasuredSize(width === 390 ? 44 : 36),
          );
          expect(searchBox.height).toBeLessThanOrEqual(48);
          if (width === 1440) {
            const filter = (await pg
              .getByRole('button', { name: 'Filter chats' })
              .boundingBox())!;
            const typed = (await search.boundingBox())!;
            expect(typed.x + typed.width).toBeLessThanOrEqual(filter.x);
            expect(filter.x + filter.width).toBeLessThanOrEqual(
              searchBox.x + searchBox.width,
            );
            expect(filter.y).toBeGreaterThanOrEqual(searchBox.y);
            const row = pg.locator('.inbox-row--card').first();
            const clock = (await row
              .locator('.chat-row__timing')
              .boundingBox())!;
            const title = (await row
              .locator('.inbox-row__title')
              .boundingBox())!;
            expect(clock.y + clock.height).toBeLessThanOrEqual(title.y + 1);
            await row.hover();
            for (const action of await row
              .locator('.inbox-row__actions button')
              .all()) {
              const box = (await action.boundingBox())!;
              const hittable = await action.evaluate((el) => {
                const r = el.getBoundingClientRect();
                return el.contains(
                  document.elementFromPoint(
                    r.x + r.width / 2,
                    r.y + r.height / 2,
                  ),
                );
              });
              expect(hittable).toBe(true);
              expect(box.y + box.height).toBeGreaterThan(clock.y);
            }
          }
          await pg.mouse.move(width - 1, 1);
          await pg.screenshot({
            path: resolve(artifacts, `inbox-${width}-${theme}.png`),
            animations: 'disabled',
          });
        } finally {
          await pg.close();
        }
      }
  });

  test('renders lane D Station identity and mobile header controls at desktop and phone widths', async () => {
    seed();
    const row = item({
      id: 'lane-d-peer',
      title: 'Review the latest repository changes',
      projectLabel: 'Station',
      projectSlug: 'station',
      environmentLabel: 'Build Station',
    });
    const { container, unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatDockMobileHeader
          showDrawerToggle={false}
          showConnection
          sessionTitle="Repository review"
          agentIdentity={null}
          activeCount={1}
          unreadCount={0}
          inboxTriggerRef={createRef<HTMLButtonElement>()}
          onToggleInbox={vi.fn()}
          onToggleSidebar={vi.fn()}
          onDragPointerDown={vi.fn()}
          onDragClickCapture={vi.fn()}
          dockToggle={null}
          extentToggle={{ maximized: false, onToggle: vi.fn() }}
          onNewChat={vi.fn()}
          overflow={{
            onCollapseDock: vi.fn(),
            onExpandDock: vi.fn(),
            onRestoreDock: vi.fn(),
            isDockMaximized: false,
            onOpenConversation: vi.fn(),
            onOpenChatSettings: vi.fn(),
            onOpenProject: null,
            openProjectName: null,
            onOpenProfile: vi.fn(),
            onOpenAppSettings: vi.fn(),
          }}
        />
        <InboxRow
          item={row}
          isCurrent={false}
          isSnoozed={false}
          now={NOW}
          onActivate={vi.fn()}
          hoverCard={false}
          projectIcon="🚉"
        />
      </QueryClientProvider>,
    );
    const markup = container.innerHTML;
    unmount();
    const artifacts = resolve(REPO_ROOT, '.surface/ux-lane-D');
    await mkdir(artifacts, { recursive: true });
    for (const width of [390, 412, 1440])
      for (const theme of ['dark', 'light']) {
        const pg = await browser.newPage({ viewport: { width, height: 915 } });
        try {
          await pg.setContent(
            page(markup).replace('data-theme="dark"', `data-theme="${theme}"`),
          );
          await settle(pg);
          await expect(
            pg.getByText('Station: Build Station').count(),
          ).resolves.toBe(1);
          const order = await pg.evaluate(() => {
            const actions = document
              .querySelector('[aria-label="Chat actions"]')!
              .getBoundingClientRect();
            const extent = document
              .querySelector('[aria-label="Full screen chat"]')!
              .getBoundingClientRect();
            return {
              actions: actions.x,
              extent: extent.x,
              sameLine:
                Math.abs(
                  actions.y + actions.height / 2 - extent.y - extent.height / 2,
                ) < 1,
              overflow: document.body.scrollWidth > innerWidth,
            };
          });
          // The size control keeps the trailing corner (`dockChromeActions`).
          expect(order.actions).toBeLessThan(order.extent);
          expect(order.sameLine).toBe(true);
          expect(order.overflow).toBe(false);
          const stationBorder = await pg
            .locator('.inbox-row__chip--remote')
            .evaluate((mark) => getComputedStyle(mark).borderTopWidth);
          expect(stationBorder).toBe('1px');
          await pg.screenshot({
            path: resolve(artifacts, `identity-header-${width}-${theme}.png`),
          });
        } finally {
          await pg.close();
        }
      }
  });

  test('a Task family keeps its work-chat disclosure readable without horizontal overflow', async () => {
    const tasks = [
      {
        id: 'task-release',
        projectId: 'station',
        title: 'Release the reviewed update',
        description: '',
        createdBy: 'user',
        priority: 'normal' as const,
        status: 'in_progress' as const,
        createdAt: '2026-09-30T10:00:00Z',
        updatedAt: '2026-09-30T10:01:00Z',
        workChatConversationIds: ['release-chat'],
      },
    ];
    const items = buildHomeWorkItems({
      chats: {},
      sessions: [],
      agents: [],
      tasks,
      chatItems: [
        item({
          id: 'release-chat',
          conversationId: 'release-chat',
          title: 'Review the release',
          lifecycleLabel: 'Running',
        }),
      ],
      retainTaskChildren: true,
    });
    const work = { items, facts: buildWorkFacts({ items, tasks }) };
    const artifacts = resolve(REPO_ROOT, '.surface/task-chat-review');
    await mkdir(artifacts, { recursive: true });
    for (const width of [390, 1440]) {
      const markup =
        width === 390
          ? sheetMarkup(undefined, undefined, work)
          : panelMarkup(undefined, undefined, work);
      for (const theme of ['dark', 'light']) {
        const pg = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          await pg.setContent(
            page(markup).replace('data-theme="dark"', `data-theme="${theme}"`),
          );
          await settle(pg);
          const disclosure = pg.getByRole('button', { name: /work chat/ });
          expect(await disclosure.count()).toBe(1);
          const box = await disclosure.boundingBox();
          expect(box!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
          expect(
            await pg
              .getByText('Release the reviewed update', { exact: true })
              .count(),
          ).toBe(1);
          expect(
            await pg.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            ),
          ).toBe(false);
          await pg.screenshot({
            path: resolve(artifacts, `task-family-${width}-${theme}.png`),
          });
        } finally {
          await pg.close();
        }
      }
    }
  });

  test('subagent titles and incomplete results remain readable beside their status and elapsed time', async () => {
    const { container } = render(
      <SubagentTranscriptCard
        child={{
          item: {
            producer: 'engine-subagent',
            reporterThreadId: 'parent',
            childId: 'review',
            status: 'completed',
            title:
              'Complete all scoped transport documentation reviews and remaining acceptance captures',
            startedAt: '2026-10-30T10:00:00Z',
            endedAt: '2026-10-30T10:06:37Z',
            result: {
              summary:
                'Partial review committed; 75 documents and 8 captures remain.',
            },
          },
          provider: 'codex',
          toolAnchor: true,
        }}
      />,
    );
    await vi.waitFor(() =>
      expect(
        container.querySelector('[data-brand-key="codex"] svg'),
      ).not.toBeNull(),
    );
    const artifacts = resolve(REPO_ROOT, '.surface/mobile-inbox-review');
    await mkdir(artifacts, { recursive: true });
    for (const width of [390, 412, 1440]) {
      for (const theme of ['dark', 'light']) {
        const pg = await browser.newPage({ viewport: { width, height: 915 } });
        try {
          await pg.setContent(
            `<html data-theme="${theme}"><style>${css}\n${resolveCssImports(resolve(import.meta.dirname, '../../chat/SubagentTranscriptCard.css'))}</style><body><div style="max-width:560px;padding:16px">${container.innerHTML}</div></body></html>`,
          );
          const card = pg.locator('.subagent-card');
          const title = await card
            .locator('.subagent-card__title')
            .boundingBox();
          const status = await card
            .locator('.subagent-card__status')
            .boundingBox();
          const time = await card
            .locator('.subagent-card__elapsed')
            .boundingBox();
          expect(title && status && time).toBeTruthy();
          expect(status!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
          expect(time!.x).toBeGreaterThanOrEqual(title!.x + title!.width);
          expect(
            await card.locator('.subagent-card__preview').textContent(),
          ).toContain('75 documents');
          expect(
            await card.locator('.subagent-card__elapsed').textContent(),
          ).toBe('6m 37s');
          expect(
            await pg.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            ),
          ).toBe(false);
          await pg.screenshot({
            path: resolve(artifacts, `subagents-${width}-${theme}.png`),
          });
        } finally {
          await pg.close();
        }
      }
    }
  });

  test.each([390, 1440])(
    'hovering a row changes neither its height nor where its text sits at %ipx',
    async (width) => {
      const markup = panelMarkup();
      // The fixture must contain what it claims to measure.
      expect(markup).toContain('inbox-row__chips');
      const pg = await browser.newPage({
        viewport: { width, height: 900 },
      });
      try {
        await pg.setContent(page(markup));
        await settle(pg);
        const rows = pg.locator('[data-testid="inbox-row"]');
        expect(await rows.count()).toBe(ITEMS.length);
        const running = pg.locator('[data-row-key="running"]');
        expect(await running.locator('.inbox-row__elapsed').count()).toBe(1);
        const measure = (index: number) =>
          rows.nth(index).evaluate((row) => {
            const box = (selector: string) => {
              const rect = row.querySelector(selector)?.getBoundingClientRect();
              return rect
                ? [rect.left, rect.top, rect.width, rect.height]
                : null;
            };
            const actions = row.querySelector('.inbox-row__actions');
            return {
              height: row.getBoundingClientRect().height,
              top: row.getBoundingClientRect().top,
              title: box('.inbox-row__title'),
              meta: box('.inbox-row__project-line'),
              status: box('[data-testid="inbox-row-status"]'),
              actionsOpacity: actions
                ? getComputedStyle(actions).opacity
                : null,
            };
          });
        for (let index = 0; index < ITEMS.length; index += 1) {
          await pg.mouse.move(1000, 10);
          const rest = await measure(index);
          expect(rest.actionsOpacity, 'actions hidden at rest').toBe('0');
          await rows.nth(index).hover();
          const hovered = await measure(index);
          expect(hovered.actionsOpacity, 'actions revealed on hover').toBe('1');
          expect({ ...hovered, actionsOpacity: null }).toEqual({
            ...rest,
            actionsOpacity: null,
          });
          // The ⋯ lies on the time, never on the name or the state.
          const over = await rows.nth(index).evaluate((row) => {
            const rect = (selector: string) =>
              row.querySelector(selector)!.getBoundingClientRect();
            const menu = rect('.inbox-row__actions');
            const word = rect('.inbox-row__word');
            return {
              name: rect('.inbox-row__title').top - menu.bottom,
              top: menu.top - row.getBoundingClientRect().top,
              // A word only read out takes no place.
              word: word.width > 2 ? menu.left - word.right : 0,
              state: getComputedStyle(row.querySelector('.inbox-row__status')!)
                .opacity,
              time: [
                ...row.querySelectorAll(
                  '.chat-row__timing > :not(.inbox-row__status)',
                ),
              ].map((element) => getComputedStyle(element).opacity),
            };
          });
          expect(over.name).toBeGreaterThanOrEqual(-1);
          expect(over.top).toBeGreaterThanOrEqual(0);
          expect(over.word).toBeGreaterThanOrEqual(-1);
          expect(over.state).toBe('1');
          expect(new Set(over.time)).toEqual(new Set(['0']));
          // Rows below must not move either.
          if (index + 1 < ITEMS.length) {
            await pg.mouse.move(1000, 10);
            const below = (await measure(index + 1)).top;
            await rows.nth(index).hover();
            expect((await measure(index + 1)).top).toBe(below);
          }
        }
      } finally {
        await pg.close();
      }
    },
  );

  test('both Inbox hosts paint the project accent without changing row height', async () => {
    const accent = 'rgb(20, 100, 180)';
    const accents = new Map([['station', accent]]);
    const cases = [
      {
        label: 'panel',
        plain: panelMarkup(),
        painted: panelMarkup(accents),
        viewport: { width: 1280, height: 900 },
      },
      {
        label: 'sheet',
        plain: sheetMarkup(),
        painted: sheetMarkup(accents),
        viewport: { width: 390, height: 844 },
      },
    ];
    for (const { label, plain, painted, viewport } of cases) {
      // The fixture must contain what it claims to compare.
      expect(plain).toContain('project-icon--initials');
      expect(painted).toContain('inbox-row__project-accent');
      const pg = await browser.newPage({ viewport });
      try {
        const measure = async (markup: string) => {
          await pg.setContent(page(markup));
          await settle(pg);
          return pg
            .locator('[data-testid="inbox-row"]')
            .evaluateAll((rows) =>
              rows.map((row) => row.getBoundingClientRect().height),
            );
        };
        const plainHeights = await measure(plain);
        const paintedHeights = await measure(painted);
        const line = pg.locator(
          '[data-row-key="running"] .inbox-row__project-line',
        );
        const initials = line.locator(
          '.inbox-row__project-accent.project-icon--initials',
        );
        const shadow = await initials.evaluate(
          (element) => getComputedStyle(element).boxShadow,
        );
        expect(shadow).toContain(accent);
        expect(shadow).toContain('inset');
        const mark = await initials.boundingBox();
        const name = await line.locator('.inbox-row__project').boundingBox();
        const time = await pg
          .locator('[data-row-key="running"] .chat-row__timing')
          .boundingBox();
        expect(name!.width).toBeGreaterThan(0);
        expect(name!.x + name!.width).toBeLessThanOrEqual(time!.x);
        expect(mark!.width).toBe(16);
        expect(mark!.x + mark!.width).toBeLessThanOrEqual(name!.x);
        expect(
          Math.abs(mark!.y + mark!.height / 2 - name!.y - name!.height / 2),
        ).toBeLessThan(2);
        expect(plainHeights.length, label).toBe(ITEMS.length);
        expect(paintedHeights, `${label} row heights`).toEqual(plainHeights);
      } finally {
        await pg.close();
      }
    }
  });

  test("a project icon changes no row's height either, and is drawn at its size", async () => {
    // A real 1x1 PNG, so the image loads rather than falling back.
    const icons = new Map([
      [
        'station',
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      ],
    ]);
    const accents = new Map([['station', 'var(--event-tool-call)']]);
    const cases = [
      {
        label: 'panel',
        plain: panelMarkup(accents),
        painted: panelMarkup(accents, icons),
        viewport: { width: 1280, height: 900 },
      },
      {
        label: 'sheet',
        plain: sheetMarkup(accents),
        painted: sheetMarkup(accents, icons),
        viewport: { width: 390, height: 844 },
      },
    ];
    for (const { label, plain, painted, viewport } of cases) {
      // The fixture must contain what it claims to compare.
      expect(plain, label).not.toContain('project-icon--icon');
      expect(painted, label).toContain('project-icon--icon');
      const pg = await browser.newPage({ viewport });
      try {
        const measure = async (markup: string) => {
          await pg.setContent(page(markup));
          await settle(pg);
          return pg
            .locator('[data-testid="inbox-row"]')
            .evaluateAll((rows) =>
              rows.map((row) => row.getBoundingClientRect().height),
            );
        };
        const plainHeights = await measure(plain);
        const paintedHeights = await measure(painted);
        const icon = await pg
          .locator('.inbox-row__project-accent.project-icon--icon')
          .first()
          .boundingBox();
        expect(icon?.width, `${label} icon width`).toBe(16);
        expect(icon?.height, `${label} icon height`).toBe(16);
        if (label === 'sheet') {
          const line = pg.locator('.inbox-row__project-line').first();
          expect(await line.locator('.project-icon--icon').count()).toBe(1);
          const name = await line.locator('.inbox-row__project').boundingBox();
          expect(icon!.x + icon!.width).toBeLessThanOrEqual(name!.x);
          expect(
            Math.abs(icon!.y + icon!.height / 2 - name!.y - name!.height / 2),
          ).toBeLessThan(2);
        }
        expect(paintedHeights, `${label} row heights`).toEqual(plainHeights);
      } finally {
        await pg.close();
      }
    }
  });

  test('the hover card paints above a docked region, not under it', async () => {
    // A Home row beside a right-docked chat opens its card over that region;
    // the dock sits at --layer-dock, so a card on the page popover layer is
    // covered by it. Measured through the real cascade, against the tokens.
    const pg = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    try {
      await pg.setContent(
        page(
          '<div class="chat-dock-inbox-hover-card" data-testid="card">card</div>',
        ),
      );
      const layers = await pg.evaluate(() => {
        const token = (name: string) =>
          Number.parseInt(
            getComputedStyle(document.documentElement).getPropertyValue(name),
            10,
          );
        const card = document.querySelector('[data-testid="card"]');
        if (!card) throw new Error('card not rendered');
        return {
          card: Number.parseInt(getComputedStyle(card).zIndex, 10),
          dock: token('--layer-dock'),
          navigation: token('--layer-navigation'),
        };
      });
      expect(Number.isFinite(layers.dock)).toBe(true);
      expect(layers.card).toBeGreaterThan(layers.dock);
      // Below the navigation layer: the phone's sidebar drawer still covers
      // a card left open behind it.
      expect(layers.card).toBeLessThan(layers.navigation);
    } finally {
      await pg.close();
    }
  });

  test.each([
    { width: 320, theme: 'dark' },
    { width: 320, theme: 'light' },
    { width: 390, theme: 'dark' },
    { width: 390, theme: 'light' },
    { width: 1440, theme: 'dark' },
    { width: 1440, theme: 'light' },
  ])(
    'revealed actions meet the target floor and stay inside their row at $width in $theme',
    async ({ width, theme }) => {
      const items = [
        ...ITEMS,
        item({
          id: 'server-draft',
          kind: 'orchestration',
          kindLabel: 'Session',
          lifecycleLabel: 'Draft',
          orchestrationThreadId: 'server-draft',
          chatSessionId: undefined,
        }),
      ];
      const pg = await browser.newPage({
        viewport: { width, height: 900 },
      });
      try {
        await pg.setContent(
          page(
            panelMarkup(undefined, undefined, { items, facts: FACTS }),
          ).replace('data-theme="dark"', `data-theme="${theme}"`),
        );
        await settle(pg);
        const rows = pg.locator('[data-testid="inbox-row"]');
        const count = await rows.count();
        let cards = 0;
        let adjacentActionRows = 0;
        for (let index = 0; index < count; index += 1) {
          const row = rows.nth(index);
          await row.hover();
          const measured = await row.evaluate((element) => {
            const rowBox = element.getBoundingClientRect();
            return {
              slim: element.classList.contains('inbox-row--slim'),
              rowTop: rowBox.top,
              rowBottom: rowBox.bottom,
              rowLeft: rowBox.left,
              rowRight: rowBox.right,
              targets: [...element.querySelectorAll('.inbox-row__action')].map(
                (action) => {
                  const rect = action.getBoundingClientRect();
                  const after = getComputedStyle(action, '::after');
                  const top = rect.top + Number.parseFloat(after.top);
                  const height = Number.parseFloat(after.height);
                  const left = rect.left + Number.parseFloat(after.left);
                  const right = rect.right - Number.parseFloat(after.right);
                  return {
                    label: action.getAttribute('aria-label'),
                    top,
                    bottom: top + height,
                    height,
                    left,
                    right,
                    edgeHits: [left + 1, right - 1].map((horizontal) => {
                      const hit = document.elementFromPoint(
                        horizontal,
                        top + height / 2,
                      );
                      return hit !== null && action.contains(hit);
                    }),
                  };
                },
              ),
            };
          });
          // The row's one ⋯ menu, and a Draft's in-place Discard beside it.
          expect(measured.targets.length).toBeGreaterThanOrEqual(1);
          if (measured.targets.length > 1) adjacentActionRows += 1;
          for (const [position, target] of measured.targets.entries()) {
            // Inside the row's own box: never the row above or below.
            expect(target.top, `${target.label} top`).toBeGreaterThanOrEqual(
              measured.rowTop - 0.01,
            );
            expect(target.bottom, `${target.label} bottom`).toBeLessThanOrEqual(
              measured.rowBottom + 0.01,
            );
            expect(target.left, `${target.label} left`).toBeGreaterThanOrEqual(
              measured.rowLeft - 0.01,
            );
            expect(target.right, `${target.label} right`).toBeLessThanOrEqual(
              measured.rowRight + 0.01,
            );
            expect(target.edgeHits, `${target.label} hit edges`).toEqual([
              true,
              true,
            ]);
            if (!measured.slim) {
              expect(target.height, `${target.label}`).toBeGreaterThanOrEqual(
                MIN_TOUCH_TARGET_PX,
              );
              if (width === 320 || width === 390) {
                expect(
                  target.right - target.left,
                  `${target.label} width`,
                ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
              }
            }
            if (position > 0) {
              expect(target.left).toBeGreaterThanOrEqual(
                measured.targets[position - 1].right - 0.01,
              );
            }
          }
          const evidence = process.env.STATION_UI_EVIDENCE_DIR;
          if (evidence && (index === 0 || measured.targets.length > 1)) {
            const subject =
              measured.targets.length > 1 ? 'draft-actions' : 'actions';
            await pg.screenshot({
              path: `${evidence}/inbox-hover-${subject}-${width}-${theme}.png`,
            });
          }
          if (!measured.slim) cards += 1;
        }
        expect(cards).toBeGreaterThanOrEqual(4);
        expect(adjacentActionRows).toBeGreaterThanOrEqual(1);
      } finally {
        await pg.close();
      }
    },
  );

  test.each([320, 360, 390, 412])(
    'on a %ipx window a card row’s ⋯ action is a 44px target in both directions, by the Gallery’s own audit',
    async (width) => {
      const pg = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await pg.setContent(page(`<div id="root">${panelMarkup()}</div>`));
        await settle(pg);
        const audit = (await pg.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
        // The anti-inert guard: the audit saw the rows' ⋯ actions at all.
        const actions = await pg
          .locator(
            '[data-testid="inbox-row"]:not(.inbox-row--slim) .inbox-row__action',
          )
          .count();
        expect(actions).toBeGreaterThanOrEqual(4);
        const small = audit.smallTargets.filter((target) =>
          target.anchor.includes('chat-dock-inbox__row-action'),
        );
        expect(small).toEqual([]);
      } finally {
        await pg.close();
      }
    },
  );

  test.each([320, 360, 390, 412])(
    'on a %ipx window the widened ⋯ never covers the row title',
    async (width) => {
      const pg = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await pg.setContent(page(`<div id="root">${panelMarkup()}</div>`));
        await settle(pg);
        const rows = pg.locator(
          '[data-testid="inbox-row"].inbox-row--has-actions:not(.inbox-row--slim)',
        );
        const count = await rows.count();
        expect(count).toBeGreaterThanOrEqual(4);
        for (let index = 0; index < count; index += 1) {
          const row = rows.nth(index);
          // Its shortest time is when the ⋯ reaches furthest past it.
          await row.evaluate((element) => {
            const time = element.querySelector('.inbox-row__time');
            if (time) time.textContent = '2m';
          });
          await row.hover();
          const measured = await row.evaluate((element) => ({
            titleTop: element
              .querySelector('.inbox-row__title')!
              .getBoundingClientRect().top,
            actionBottom: element
              .querySelector('.inbox-row__action')!
              .getBoundingClientRect().bottom,
          }));
          expect(measured.actionBottom).toBeLessThanOrEqual(
            measured.titleTop + 1,
          );
        }
      } finally {
        await pg.close();
      }
    },
  );

  test('hit-testing just outside a hovered row never lands on that row’s actions', async () => {
    const pg = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    try {
      await pg.setContent(page(panelMarkup()));
      await settle(pg);
      const rows = pg.locator('[data-testid="inbox-row"]');
      const count = await rows.count();
      let probes = 0;
      for (let index = 0; index < count; index += 1) {
        const row = rows.nth(index);
        await row.hover();
        const hits = await row.evaluate((element) => {
          const rowBox = element.getBoundingClientRect();
          const owner = (x: number, y: number) =>
            document
              .elementFromPoint(x, y)
              ?.closest('[data-testid="inbox-row"]')
              ?.getAttribute('data-row-key') ?? null;
          return [...element.querySelectorAll('.inbox-row__action')].flatMap(
            (action) => {
              const rect = action.getBoundingClientRect();
              const x = rect.left + rect.width / 2;
              return [
                // One pixel into whatever is above, and below, this row.
                owner(x, rowBox.top - 1),
                owner(x, rowBox.bottom + 1),
              ];
            },
          );
        });
        const key = await row.getAttribute('data-row-key');
        probes += hits.length;
        expect(hits, `row ${key}`).not.toContain(key);
      }
      expect(probes).toBeGreaterThanOrEqual(2 * ITEMS.length);
    } finally {
      await pg.close();
    }
  });

  test('Inbox status icons stay still in both motion settings', async () => {
    const markup = panelMarkup();
    const animations = async (reducedMotion: 'reduce' | 'no-preference') => {
      const pg = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        reducedMotion,
      });
      try {
        await pg.setContent(page(markup));
        return await pg.evaluate(() =>
          Object.fromEntries(
            [...document.querySelectorAll('[data-testid="inbox-row"]')].map(
              (row) => {
                const moving = [row, ...row.querySelectorAll('*')]
                  .map((element) => getComputedStyle(element))
                  .filter(
                    (style) =>
                      style.animationName !== 'none' &&
                      style.animationIterationCount === 'infinite',
                  )
                  .map((style) => style.animationName);
                return [row.getAttribute('data-row-key'), moving];
              },
            ),
          ),
        );
      } finally {
        await pg.close();
      }
    };
    const still = {
      approval: [],
      running: [],
      idle: [],
      failed: [],
      snoozed: [],
      earlier: [],
    };
    expect(await animations('no-preference')).toEqual(still);
    expect(await animations('reduce')).toEqual(still);
  });

  /** Every touch-chrome action is 44x44, inside its row's box (the picker
   *  pins its one ⋯ to the row's corner, #3144), never spilling below or
   *  past it, and the row's title keeps a readable width. */
  async function auditTouchRows(
    pg: import('@playwright/test').Page,
    minimumTitleWidth: number,
  ) {
    const actions = pg.locator('.inbox-row--touch .inbox-row__action');
    const count = await actions.count();
    expect(count).toBeGreaterThanOrEqual(ITEMS.length);
    for (let index = 0; index < count; index += 1) {
      const box = await actions.nth(index).boundingBox();
      const label = await actions.nth(index).getAttribute('aria-label');
      expect(box, `${label} is visible`).not.toBeNull();
      expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
    }
    const rows = await pg.evaluate(() =>
      [...document.querySelectorAll('.inbox-row--touch')].map((row) => {
        const rowBox = row.getBoundingClientRect();
        const actionsBox = row
          .querySelector('.inbox-row__actions')
          ?.getBoundingClientRect();
        return {
          key: row.getAttribute('data-row-key'),
          targets: row.querySelectorAll('.inbox-row__action').length,
          title: row.querySelector('.inbox-row__title')!.getBoundingClientRect()
            .width,
          right: rowBox.right,
          wrapped: actionsBox
            ? actionsBox.right > rowBox.right + 0.5 ||
              actionsBox.bottom > rowBox.bottom + 0.5 ||
              actionsBox.top < rowBox.top - 0.5
            : false,
        };
      }),
    );
    expect(rows.length).toBe(ITEMS.length);
    for (const row of rows) {
      expect(row.wrapped, `${row.key} actions wrapped under the row`).toBe(
        false,
      );
      // Details plus at most one more target, on every row.
      expect(row.targets, `${row.key} targets`).toBeLessThanOrEqual(2);
      expect(row.title, `${row.key} title width`).toBeGreaterThanOrEqual(
        minimumMeasuredSize(minimumTitleWidth),
      );
    }
    return rows;
  }

  // #3144's phone picker owns a card layout: the single Details action sits
  // inside the card, with space reserved beside the two-line title/metadata.
  // The coarse-pointer dock panel above still owns the beside-the-row layout.
  test.each([
    [390, 200],
    [320, 160],
  ])(
    'phone rows at %ipx keep a full-width touch target and at least %ipx for the title',
    async (width, minimumTitleWidth) => {
      const pg = await browser.newPage({
        viewport: { width, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      try {
        await pg.setContent(page(sheetMarkup()));
        await settle(pg);
        const rows = pg.locator('.mobile-inbox__list .inbox-row--touch');
        expect(await rows.count()).toBe(ITEMS.length);
        for (const row of await rows.all()) {
          await row.scrollIntoViewIfNeeded();
          const open = row.locator('.inbox-row__open');
          const rect = (await open.boundingBox())!;
          const title = (await row.locator('.inbox-row__title').boundingBox())!;
          const clock = (await row.locator('.chat-row__timing').boundingBox())!;
          expect(rect.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
          expect(rect.x + rect.width).toBeLessThanOrEqual(width);
          expect(title.width).toBeGreaterThanOrEqual(
            minimumMeasuredSize(minimumTitleWidth),
          );
          expect(clock.y + clock.height).toBeLessThanOrEqual(title.y + 1);
          expect(
            await open.evaluate((el) => {
              const r = el.getBoundingClientRect();
              return [r.left + 4, r.right - 4].every((x) =>
                el.contains(document.elementFromPoint(x, r.top + r.height / 2)),
              );
            }),
          ).toBe(true);
          expect(await row.locator('.inbox-row__action').count()).toBe(0);
        }
      } finally {
        await pg.close();
      }
    },
  );

  test('a phone row starts its first line with the Project and ends it with who works in it, by mark and by name, above the title', async () => {
    seed();
    const { unmount } = render(
      <MobileInboxPanel
        open
        tasks={[
          item({
            id: 'codex-row',
            provider: 'codex',
            agentLabel: 'Codex',
          }),
        ]}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
      />,
    );
    const markup = document.body.innerHTML;
    unmount();
    expect(markup, 'fixture draws an engine mark').toContain('identity-marks');
    const pg = await browser.newPage({
      viewport: { width: 412, height: 915 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      await pg.setContent(page(markup));
      await settle(pg);
      const line = await pg
        .locator('.mobile-inbox__list .inbox-row--touch')
        .first()
        .evaluate((row) => {
          const box = (selector: string) => {
            const rect = row.querySelector(selector)!.getBoundingClientRect();
            const { left, right, top, bottom, width } = rect;
            return { left, right, top, bottom, width };
          };
          return {
            row: box('.inbox-row__open'),
            marks: box('.identity-marks'),
            title: box('.inbox-row__title'),
            project: box('.inbox-row__project'),
          };
        });
      expect(line.project.left).toBeLessThan(
        line.row.left + line.row.width / 2,
      );
      expect(line.marks.left).toBeGreaterThan(line.project.right);
      expect(line.row.right - line.marks.right).toBeLessThanOrEqual(16);
      expect(line.marks.bottom).toBeLessThanOrEqual(line.title.top + 1);
      expect(line.marks.width).toBeGreaterThanOrEqual(16);
      expect(await pg.getByRole('img', { name: 'Codex' }).count()).toBe(1);
    } finally {
      await pg.close();
    }
  });

  test('the actions a touch row keeps in its Details sheet are 44px targets on a phone', async () => {
    seed();
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <InboxRow
          item={ITEMS[1]}
          isCurrent={false}
          isSnoozed={false}
          now={NOW}
          chrome="touch"
          onActivate={vi.fn()}
          onSnoozeWake={vi.fn()}
          done={{ done: false, onSelect: vi.fn() }}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Details for/ }));
    await screen.findByTestId('inbox-row-details', {}, { timeout: 8000 });
    const markup = document.body.innerHTML;
    view.unmount();
    const pg = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      await pg.setContent(page(markup));
      await settle(pg);
      const buttons = pg.locator('.chat-dock-inbox-details__menu .menu-row');
      const labels: string[] = [];
      for (let index = 0; index < (await buttons.count()); index += 1) {
        const box = await buttons.nth(index).boundingBox();
        const label = (await buttons.nth(index).textContent()) ?? '';
        labels.push(label);
        expect(box, `${label} is visible`).not.toBeNull();
        expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(
          MIN_TOUCH_TARGET_PX,
        );
      }
      expect(labels).toEqual([
        'Open chat',
        'Mark done',
        ...snoozeChoices(NOW).map(
          (choice) => `${choice.label}, ${choice.hint}`,
        ),
      ]);
    } finally {
      await pg.close();
    }
  });

  test('a coarse pointer gets the touch chrome in the dock panel', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    let markup: string;
    try {
      markup = panelMarkup();
    } finally {
      window.matchMedia = original;
    }
    expect(markup).not.toContain('inbox-row--hover');
    const pg = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      hasTouch: true,
    });
    try {
      await pg.setContent(page(markup));
      await settle(pg);
      const rows = await auditTouchRows(pg, 100);
      expect(rows.length).toBe(ITEMS.length);
    } finally {
      await pg.close();
    }
  });

  // A touch row's always-visible actions (Details, Snooze, Close) are bare
  // glyphs on a hover chrome, revealed by the pointer. Kept on screen for a
  // coarse pointer, a bare "i" and clock beside a row read as status icons,
  // and a `title` never shows to a finger. Each must say what it does to
  // assistive tech and to the eye: a name, a hover tooltip, and a drawn
  // button surface.
  test('a touch row draws its always-visible actions as named buttons, in both themes', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    let markup: string;
    try {
      markup = panelMarkup();
    } finally {
      window.matchMedia = original;
    }
    for (const theme of ['dark', 'light'] as const) {
      for (const width of [1000, 390]) {
        const pg = await browser.newPage({
          viewport: { width, height: 900 },
          hasTouch: true,
        });
        try {
          await pg.setContent(
            page(markup).replace('data-theme="dark"', `data-theme="${theme}"`),
          );
          await settle(pg);
          const evidence = process.env.STATION_UI_EVIDENCE_DIR;
          if (evidence)
            await pg.screenshot({
              path: `${evidence}/inbox-touch-actions-${width}-${theme}.png`,
            });
          const actions = await pg.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                '.inbox-row--touch .inbox-row__action',
              ),
            ].map((action) => {
              const style = getComputedStyle(action);
              const row = action.closest('.inbox-row')!;
              return {
                name: action.getAttribute('aria-label') ?? '',
                tooltip: action.getAttribute('title') ?? '',
                drawn:
                  style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
                  style.backgroundColor !==
                    getComputedStyle(row).backgroundColor,
                outlined:
                  style.boxShadow !== 'none' ||
                  Number.parseFloat(style.borderTopWidth) > 0,
              };
            }),
          );
          expect(actions.length).toBeGreaterThanOrEqual(ITEMS.length);
          for (const action of actions) {
            expect(action.name, 'accessible name').not.toBe('');
            expect(action.tooltip, `${action.name} tooltip`).not.toBe('');
            expect(
              action.drawn || action.outlined,
              `${action.name} is drawn as a button (${theme}, ${width}px)`,
            ).toBe(true);
          }
        } finally {
          await pg.close();
        }
      }
    }
  });
});

/**
 * #3075: idle conversations whose titles grow one character at a time across
 * the phone inbox's one-to-two-line boundary. A bold title is about two
 * characters wider, so some title in this run fits one line in the regular
 * weight and needs two in bold: exactly where a naive weight change would
 * grow its row.
 */
const READ_STATE_TITLE_LENGTHS = Array.from({ length: 46 }, (_, i) => 15 + i);
function readStateWork(unread: boolean) {
  const sentence =
    'Review the unread marker design for project channels and task rooms before the release';
  return {
    items: READ_STATE_TITLE_LENGTHS.map((length, index) =>
      item({
        id: `conversation-${index}`,
        title: sentence.slice(0, length).trim(),
        // Just finished; an older one would be a single line on a phone.
        updatedAt: NOW - 60_000,
        unread,
        readVersion: 1,
      }),
    ),
    facts: new Map() as WorkFactsById,
  };
}

describe.skipIf(!chromiumAvailable)('unread row geometry (#3075)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(() => cleanup());

  test('unread draws a bold title and a dot in one place on every row, and no title has an empty line either way', async () => {
    const cases = [
      {
        label: 'panel',
        markup: (work: ReturnType<typeof readStateWork>) =>
          panelMarkup(undefined, undefined, work),
        viewport: { width: 1440, height: 4000 },
        dot: '6px',
      },
      {
        label: 'phone',
        markup: (work: ReturnType<typeof readStateWork>) =>
          sheetMarkup(undefined, undefined, work),
        viewport: { width: 390, height: 6000 },
        dot: '6px',
      },
    ];
    for (const { label, markup, viewport, dot } of cases) {
      const read = markup(readStateWork(false));
      const unread = markup(readStateWork(true));
      // The fixture must contain what it claims to compare.
      expect(read, label).not.toContain('data-unread');
      expect(unread, label).toContain('data-unread');
      const pg = await browser.newPage({ viewport });
      try {
        const measure = async (html: string) => {
          await pg.setContent(page(html));
          await settle(pg);
          return pg.locator('[data-testid="inbox-row"]').evaluateAll((rows) =>
            rows.map((row) => {
              const box = (element: Element | null) => {
                const rect = element?.getBoundingClientRect();
                return rect
                  ? [rect.left, rect.top, rect.width, rect.height]
                  : null;
              };
              const title = row.querySelector('.inbox-row__title');
              const before = title ? getComputedStyle(title, '::before') : null;
              const words = document.createRange();
              const text = row.querySelector('.inbox-row__title-text');
              if (text) words.selectNodeContents(text);
              return {
                // Room under the last line of words.
                empty:
                  title && text
                    ? title.getBoundingClientRect().bottom -
                      words.getBoundingClientRect().bottom
                    : null,
                geometry: {
                  row: box(row),
                  title: box(title),
                  text: box(row.querySelector('.inbox-row__title-text')),
                  meta: box(row.querySelector('.inbox-row__meta')),
                  status: box(
                    row.querySelector('[data-testid="inbox-row-status"]'),
                  ),
                },
                weight: title ? getComputedStyle(title).fontWeight : null,
                dot:
                  before && before.content !== 'none'
                    ? {
                        width: before.width,
                        background: before.backgroundColor,
                        left: Math.round(
                          title!.getBoundingClientRect().left +
                            Number.parseFloat(before.left),
                        ),
                      }
                    : null,
              };
            }),
          );
        };
        const before = await measure(read);
        const after = await measure(unread);
        expect(before.length, label).toBe(READ_STATE_TITLE_LENGTHS.length);
        for (const row of [...before, ...after])
          expect(row.empty, `${label}: an empty line`).toBeLessThan(8);
        for (const [index, row] of after.entries())
          expect(row.geometry.row![3]).toBeGreaterThanOrEqual(
            before[index]!.geometry.row![3]!,
          );
        // The two-line boundary is actually exercised on the phone.
        if (label === 'phone') {
          const heights = new Set(before.map((row) => row.geometry.row?.[3]));
          expect(heights.size, 'phone has one- and two-line titles').toBe(2);
        }
        for (const row of before) {
          expect(row.weight, `${label} read weight`).toBe('500');
          expect(row.dot, `${label} read dot`).toBeNull();
        }
        for (const row of after) {
          expect(row.weight, `${label} unread weight`).toBe('700');
          expect(row.dot?.width, `${label} unread dot`).toBe(dot);
          expect(row.dot?.background).not.toBe('rgba(0, 0, 0, 0)');
          // Whole inside the row's own box, and clear of the name.
          expect(row.dot!.left).toBeGreaterThanOrEqual(row.geometry.row![0]!);
          expect(
            row.dot!.left + Number.parseFloat(row.dot!.width),
          ).toBeLessThan(row.geometry.title![0]!);
          expect(row.dot!.left, `${label} dot's place`).toBe(
            after[0]!.dot!.left,
          );
        }
      } finally {
        await pg.close();
      }
    }
  });
});

test.skipIf(chromiumAvailable)(
  'inbox row geometry — Chromium not installed, cannot verify (#3043)',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so inbox row ' +
        'hover geometry (#3043) could not be measured — a missing ' +
        'precondition, not a passing check. Run `npm run install:playwright`.',
    );
  },
);
