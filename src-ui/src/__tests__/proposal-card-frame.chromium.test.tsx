/**
 * @vitest-environment jsdom
 *
 * #6035: the Appearance, Task, Device access and Automation proposal cards in
 * chat share one frame (ProposalCard): title and status, facts, then actions.
 * Each card is rendered by its own component (jsdom), then laid out by
 * Chromium with the cascade-resolved stylesheets at phone and desktop widths in
 * both themes. The test measures that the four frames are drawn alike, that
 * facts sit beside their labels on a desktop and under them on a phone, that
 * actions come last and nothing overflows, and that each card keeps its own
 * action labels in their keyboard order.
 */
import { resolve } from 'node:path';
import type { AgentJobProposal } from '@kontourai/station-contracts/agent-schedule';
import type { TaskProposal } from '@kontourai/station-contracts/task-graph';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const harness = vi.hoisted(() => ({ mobile: false }));
const host = vi.hoisted(() => ({
  apiBase: 'https://station-a.test',
  authorityKey: 'a',
  isCurrent: () => true,
}));

vi.mock('../hooks/useIsMobile', async (original) => ({
  ...(await original<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => harness.mobile,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => host,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [{ id: 'alpha', slug: 'alpha', name: 'Alpha' }],
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: 'helper', name: 'Helper' }],
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));
vi.mock('../hooks/useAppearanceStudioEnabled', () => ({
  useAppearanceStudioEnabled: () => true,
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  listSchedulerProviders: async () => [],
  previewSchedule: async () => ['2026-11-24T15:00:00.000Z'],
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useSessionRelationsQuery: () => ({ data: { links: [] } }),
  useCreateTaskMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCustomAppearanceQuery: () => ({
    data: {
      revision: 'r1',
      active: null,
      proposal: {
        id: 'appearance-1',
        name: 'Seaside',
        sourceSessionId: 'session-a',
        appearance: {
          version: 1,
          name: 'Seaside',
          palette: { dark: { accent: '#336699' } },
          css: '',
        },
      },
    },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('../workspace-panes/device/deviceToolchainApi', async (original) => ({
  ...(await original<
    typeof import('../workspace-panes/device/deviceToolchainApi')
  >()),
  useDeviceAccessProposal: () => ({
    proposal: {
      isPending: false,
      isError: false,
      error: null,
      data: {
        id: 'device-1',
        state: 'pending',
        version: '0.21.12',
        expiresAt: Date.now() + 60_000,
      },
    },
    decision: { isPending: false, isError: false, mutate: vi.fn() },
  }),
  useDeviceToolchainAction: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { AppearanceProposalCard } from '../components/chat/AppearanceProposalCard';
import DeviceAccessProposalActions from '../components/chat/DeviceAccessProposalActions';
import { TaskProposalCard } from '../components/chat/TaskProposalCard';
import { JobProposalCard } from '../components/chat-dock/JobProposalCard';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
// A run that requires a browser must fail without one, never skip to green.
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../index.css',
  '../components/StatusChip.css',
  '../components/StatusSummary.css',
  '../components/ActionRow.css',
  '../components/chat/ProposalCard.css',
  '../components/chat/AppearanceProposalCard.css',
  '../components/chat/TaskShaping.css',
  '../components/chat-dock/AgentScheduleNotes.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const taskProposal: TaskProposal = {
  title: 'Show installer progress',
  goal: 'People can see which step is running.',
  doneWhen: ['Each step shows its count.', 'Errors keep the step visible.'],
  firstStep: 'Find the installer step owner.',
};

const jobProposal = {
  id: 'proposal-1',
  conversationId: 'chat-1',
  rationale: 'You asked for this every Monday.',
  approvalPending: false,
  job: {
    name: 'weekly-review',
    displayName: 'Weekly review brief',
    prompt: 'Summarize what changed this week.',
    schedule: { kind: 'cron', expr: '0 8 * * 1', timezone: 'UTC' },
    target: { kind: 'conversation', conversationId: 'chat-1' },
  },
} as unknown as AgentJobProposal;

/** The four cards' markup, as their components render it. */
function cards(): Record<string, string> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={client}>
      <ConversationConnectionProvider
        value={{ apiBase: host.apiBase, requestScope: host }}
      >
        {node}
      </ConversationConnectionProvider>
    </QueryClientProvider>
  );
  const out: Record<string, string> = {};
  const capture = (name: string, node: ReactNode) => {
    const { container } = render(wrap(node));
    out[name] = container.innerHTML;
    cleanup();
  };
  capture(
    'automation',
    <JobProposalCard
      proposal={jobProposal}
      scope={host}
      chatAgent={{ name: 'Station Assistant' }}
      create={vi.fn()}
      readReceipt={vi.fn()}
      onOutcome={vi.fn()}
      onDecline={vi.fn()}
    />,
  );
  capture(
    'appearance',
    <AppearanceProposalCard
      proposal={{
        id: 'appearance-1',
        name: 'Seaside',
        sourceSessionId: 'session-a',
      }}
      sessionId="session-a"
    />,
  );
  capture(
    'task',
    <TaskProposalCard
      proposal={taskProposal}
      sessionId="session-a"
      turnId="turn-a"
      projectId="alpha"
    />,
  );
  capture('device', <DeviceAccessProposalActions scope={host} id="device-1" />);
  return out;
}

interface CardMeasure {
  frame: string;
  title: string;
  titleFirst: boolean;
  badge: string;
  kind: string;
  badgeInside: boolean;
  facts: { beside: boolean; under: boolean }[];
  actionsAfterFacts: boolean;
  actionsInside: boolean;
  overflows: boolean;
}

/** Each card's own action labels, in the order the keyboard reaches them. */
const ACTIONS = {
  automation: ['Create automation', 'Edit first', 'Not now'],
  appearance: ['Dismiss', 'Preview'],
  task: ['Create Task'],
  device: ['Decline', 'Allow and install'],
} as const;

describe.skipIf(!chromiumAvailable)('the proposal frame, measured', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    assertNoImportsSurvive(CSS);
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  for (const theme of ['light', 'dark'] as const) {
    for (const width of [360, 390, 1440]) {
      test(`four cards, one frame (${theme}, ${width}px)`, async () => {
        harness.mobile = width < 640;
        const markup = cards();
        const page = await browser.newPage({
          viewport: { width, height: 1600 },
        });
        try {
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${CSS}</style></head>
            <body style="margin:0;background:var(--k-bg)"><main style="box-sizing:border-box;max-width:720px;margin:0 auto;padding:0 16px;display:grid;gap:16px">
            ${Object.entries(markup)
              .map(([name, html]) => `<div data-card="${name}">${html}</div>`)
              .join('\n')}
            </main></body></html>`,
          );
          const m: Record<string, CardMeasure> = await page.evaluate(() =>
            Object.fromEntries(
              [...document.querySelectorAll<HTMLElement>('[data-card]')].map(
                (slot) => {
                  const card =
                    slot.querySelector<HTMLElement>('.proposal-card')!;
                  const style = getComputedStyle(card);
                  const box = card.getBoundingClientRect();
                  const title = card.querySelector('.status-summary__title');
                  const badge = card.querySelector('.status-summary__badge');
                  const header = card.querySelector('.status-summary');
                  const facts = card.querySelector('.proposal-card__facts');
                  const pairs = facts
                    ? [...facts.querySelectorAll('dt')].map((dt) => {
                        const dd = dt.nextElementSibling!;
                        const a = dt.getBoundingClientRect();
                        const b = dd.getBoundingClientRect();
                        return {
                          beside:
                            Math.abs(a.top - b.top) < 2 && b.left > a.right,
                          under:
                            b.top >= a.bottom - 0.5 &&
                            Math.abs(a.left - b.left) < 1,
                        };
                      })
                    : [];
                  const actions = card.querySelector('.action-row');
                  const actionsBox = actions?.getBoundingClientRect();
                  const factsBox = facts?.getBoundingClientRect();
                  return [
                    slot.dataset.card,
                    {
                      frame: [
                        style.borderTopWidth,
                        style.borderTopStyle,
                        style.borderTopColor,
                        style.borderTopLeftRadius,
                        style.paddingTop,
                        style.paddingLeft,
                        style.backgroundColor,
                        style.rowGap,
                      ].join(' | '),
                      title: title?.textContent ?? '',
                      // The title leads, after a kind line where the card
                      // has always had one (the Task card's).
                      titleFirst:
                        card.firstElementChild === header ||
                        (card.firstElementChild?.classList.contains(
                          'proposal-card__kind',
                        ) === true &&
                          card.firstElementChild.nextElementSibling === header),
                      kind:
                        card.querySelector('.proposal-card__kind')
                          ?.textContent ?? '',
                      badge: badge?.textContent ?? '',
                      // A status badge, where the card has one, stays
                      // inside the frame.
                      badgeInside:
                        !badge ||
                        badge.getBoundingClientRect().right <= box.right,
                      facts: pairs,
                      actionsAfterFacts:
                        !factsBox ||
                        !actionsBox ||
                        actionsBox.top >= factsBox.bottom,
                      actionsInside:
                        !!actionsBox &&
                        actionsBox.bottom <= box.bottom &&
                        actionsBox.right <= box.right + 0.5,
                      overflows:
                        card.scrollWidth > card.clientWidth ||
                        box.right > window.innerWidth,
                    },
                  ];
                },
              ),
            ),
          );
          expect(Object.keys(m)).toEqual([
            'automation',
            'appearance',
            'task',
            'device',
          ]);
          // One frame: the four cards are drawn alike, the Automation card's.
          const frames = new Set(Object.values(m).map((card) => card.frame));
          expect(frames.size).toBe(1);
          expect(m.automation!.title).toBe('Weekly review brief');
          expect(m.appearance!.title).toBe('Seaside');
          expect(m.task!.title).toBe('Show installer progress');
          expect(m.device!.title).toBe('Device access request');
          expect(m.automation!.badge).toBe('Proposed');
          expect(m.task!.kind).toBe('Task proposal · Review before creating');
          expect(m.task!.badge).toBe('');
          expect(m.device!.badge).toBe('Proposed');
          for (const [name, card] of Object.entries(m)) {
            expect({ name, titleFirst: card.titleFirst }).toEqual({
              name,
              titleFirst: true,
            });
            expect({ name, badgeInside: card.badgeInside }).toEqual({
              name,
              badgeInside: true,
            });
            expect({ name, actions: card.actionsInside }).toEqual({
              name,
              actions: true,
            });
            expect(card.actionsAfterFacts).toBe(true);
            expect({ name, overflows: card.overflows }).toEqual({
              name,
              overflows: false,
            });
          }
          // Facts beside their labels on a desktop, under them on a phone.
          for (const name of ['automation', 'task'] as const) {
            expect(m[name]!.facts.length).toBeGreaterThan(2);
            for (const pair of m[name]!.facts)
              expect(width < 640 ? pair.under : pair.beside).toBe(true);
          }

          // Keyboard order: each card's own labels, in their own order.
          const reached: string[] = [];
          for (let i = 0; i < 20; i++) {
            await page.keyboard.press('Tab');
            const step = await page.evaluate(() => {
              const active = document.activeElement as HTMLElement | null;
              if (!active || active === document.body) return null;
              return {
                card: active.closest<HTMLElement>('[data-card]')?.dataset.card,
                name:
                  active.getAttribute('aria-label') ??
                  active.textContent?.trim() ??
                  '',
              };
            });
            if (!step) break;
            reached.push(`${step.card}:${step.name}`);
          }
          const order = (card: keyof typeof ACTIONS) =>
            reached
              .filter((entry) => entry.startsWith(`${card}:`))
              .map((entry) => entry.slice(card.length + 1))
              .filter((name) =>
                (ACTIONS[card] as readonly string[]).includes(name),
              );
          for (const card of Object.keys(ACTIONS) as (keyof typeof ACTIONS)[])
            expect({ card, order: order(card) }).toEqual({
              card,
              order: [...ACTIONS[card]],
            });
          // The cards are reached in page order, each card's controls together.
          const sequence = reached.map((entry) => entry.split(':')[0]);
          expect([...new Set(sequence)]).toEqual([
            'automation',
            'appearance',
            'task',
            'device',
          ]);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }
});
