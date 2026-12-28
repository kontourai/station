// @vitest-environment jsdom

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import { LIFECYCLE_HOLD_MS } from '../components/chat-dock/useHeldLifecycles';
import { snoozeChoices } from '../components/inbox-row/snooze-presets';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { navigationStore } from '../contexts/navigation-store';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { writeSnooze } from '../utils/activity-snooze-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { buildOrchestrationItems } from '../views/home/home-view-model';
import type { WorkFacts } from '../views/home/work-facts';
import { peerRecordSummary } from './fixtures/peer-delegation-record';
import {
  nothingInMessages,
  renderChatList as render,
} from './helpers/chat-list-providers';

// The app supplies connection authority; these isolated row tests supply the
// project catalogue used by the scope labels without starting remote reads.
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const NOW = Date.parse('2026-07-27T18:00:00Z');

function item(
  id: string,
  lifecycleLabel: HomeWorkItem['lifecycleLabel'],
  updatedAt: number,
): HomeWorkItem {
  return {
    id,
    kind: 'chat',
    kindLabel: 'Direct chat',
    title: `${id} title`,
    projectLabel: `${id} project`,
    agentLabel: `${id} agent`,
    modelLabel: `${id} model`,
    updatedAt,
    lifecycleLabel,
    chatSessionId: id,
  };
}

const items = [
  item('active', 'Running', NOW - 60_000),
  item('attention', 'Needs attention', NOW - 120_000),
  item('done', 'Completed', NOW - 180_000),
  // Terminal and past the shared linger window, so it genuinely belongs to
  // "Earlier". (This row was a 'Recent' chat before archive#3227 A6 unified
  // the grouping with the desktop lanes — an idle-but-open chat was then
  // live, not history. Resting chats are filed by age again, but a finished
  // one is the plainest stand-in for the Earlier group.)
  item('earlier', 'Failed', NOW - 60 * 60_000),
];

function renderPanel(
  overrides: Partial<React.ComponentProps<typeof ChatDockInboxPanel>> = {},
) {
  const props: React.ComponentProps<typeof ChatDockInboxPanel> = {
    items,
    activeChatSessionId: 'active',
    openChatSessionIds: items.map((entry) => entry.id),
    onFocusChat: vi.fn(),
    onOpenConversation: vi.fn(),
    onOpenSession: vi.fn(),
    onCloseChat: vi.fn(),
    now: NOW,
    ...overrides,
  };
  return { ...render(<ChatDockInboxPanel {...props} />), props };
}

/** Opens a row's ⋯ menu by the row's title. */
function openActions(title: string) {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }));
}

describe('ChatDockInboxPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    // The device-settings singleton keeps in-memory state across tests;
    // localStorage.clear alone no longer resets the section-collapse
    // toggles the way the old per-mount localStorage readers did.
    deviceSettingsStore.reloadFromStorage();
    // The cases here unfold Earlier, as a person who folded it would.
    deviceSettingsStore.set('inboxSections', {
      snoozed: false,
      earlier: false,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('searches across projects without discarding the search text', async () => {
    deviceSettingsStore.set(
      'inboxScope',
      'project:["station:local","workshop"]',
    );
    const local = {
      ...items[0],
      projectSlug: 'workshop',
      projectLabel: 'Workshop',
    };
    const other = {
      ...items[1],
      projectSlug: 'studio',
      projectLabel: 'Studio',
    };
    renderPanel({ items: [local, other] });
    const search = screen.getByRole<HTMLInputElement>('searchbox', {
      name: 'Search chats',
    });
    nothingInMessages(other.title);
    fireEvent.change(search, { target: { value: other.title } });
    expect(
      await screen.findByText(`No chats match “${other.title}” in Workshop`),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Show 1 in other Projects' }),
    );
    expect(search.value).toBe(other.title);
    expect(
      screen.getByRole('button', { name: new RegExp(`^${other.title}`) }),
    ).toBeTruthy();
  });

  it('opens a Task’s Plan from its question count', () => {
    const navigate = vi
      .spyOn(navigationStore, 'navigate')
      .mockImplementation(() => {});
    const task: HomeWorkItem = {
      ...item('question-task', 'Needs attention', NOW - 60_000),
      kind: 'task',
      kindLabel: 'Task · Needs input',
    };
    renderPanel({
      items: [task],
      workFacts: new Map([[task.id, { taskOpenQuestionCount: 2 }]]),
    });
    fireEvent.click(screen.getByRole('button', { name: '2 open questions' }));
    expect(navigate).toHaveBeenCalledWith(
      '/tasks/question-task',
      expect.objectContaining({ taskView: 'plan' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Open task question-task title\b/ }),
    );
    expect(navigate).toHaveBeenLastCalledWith(
      '/tasks/question-task',
      expect.objectContaining({ taskView: 'overview' }),
    );
  });

  it('renders activity groups in order with their status words', () => {
    renderPanel();

    const panel = screen.getByRole('complementary', { name: 'Chats' });
    const labels = Array.from(
      panel.querySelectorAll(
        '.chat-dock-inbox__group-label, .chat-dock-inbox__section-toggle',
      ),
    ).map((node) => node.textContent?.replace(/^[+−]/, ''));

    // Empty live groups (Not started here) are omitted; the historic groups keep
    // their always-present headers.
    expect(labels).toEqual([
      'Needs you · 1',
      'Working · 1',
      'Just finished · 1',
      'Earlier · 1',
    ]);
    // The Running row says the lane's word, never "Active". Heading and mark
    // show it already, so it is only read out.
    expect(
      within(screen.getByRole('region', { name: /^Working/ })).getByText(
        'Working',
        { selector: '.inbox-row__word.sr-only' },
      ),
    ).not.toBeNull();
    expect(screen.queryByText('Active')).toBeNull();
    expect(
      screen.getByText('Needs you', { selector: '.inbox-row__word.sr-only' }),
    ).not.toBeNull();
    expect(
      screen.getByText('Idle', { selector: '.inbox-row__word' }),
    ).not.toBeNull();
  });

  it('files a resting Ready session by its age — not Running, and never an "Active now" group', () => {
    // The owner's report: "'Active' feels incorrect when there's no
    // activity". A Ready session has no turn in flight; it must not sit
    // under a heading that claims activity.
    const ready = item('ready', 'Ready', NOW - 30 * 60_000);
    renderPanel({
      items: [...items, ready],
      openChatSessionIds: [...items, ready].map((entry) => entry.id),
    });

    const rowName = /^ready title.*ready project/;
    fireEvent.click(screen.getByRole('button', { name: /^Earlier/ }));
    const earlier = screen.getByRole('region', { name: /^Earlier/ });
    const row = within(earlier).getByRole('button', { name: rowName });
    expect(within(row).getAllByText('30m ago', { exact: true })).toHaveLength(
      1,
    );
    expect(within(row).queryByText(/last activity/i)).toBeNull();
    const running = screen.getByRole('region', { name: /^Working/ });
    expect(within(running).queryByRole('button', { name: rowName })).toBeNull();
    expect(
      within(running).getByRole('button', {
        name: /^active title.*active project/,
      }),
    ).not.toBeNull();
    expect(
      within(screen.getByRole('region', { name: /^Needs you/ })).getByRole(
        'button',
        { name: /^attention title.*attention project/ },
      ),
    ).not.toBeNull();
    expect(screen.queryByRole('region', { name: 'Active now' })).toBeNull();
    // Nothing here is a draft, so no "Not started" shelf appears.
    const labels = Array.from(
      document.querySelectorAll(
        '.chat-dock-inbox__group-label, .chat-dock-inbox__section-toggle',
      ),
    ).map((node) => node.textContent?.replace(/^[+−]/, ''));
    expect(labels).toEqual([
      'Needs you · 1',
      'Working · 1',
      'Just finished · 1',
      'Earlier · 2',
    ]);
  });

  it('a chat without a Project says nothing about it, also beside chats that have one', () => {
    renderPanel({
      items: [
        {
          ...item('one', 'Ready', NOW - 60_000),
          projectLabel: 'No project',
        },
        { ...item('two', 'Ready', NOW - 60_000), projectSlug: 'shop' },
      ],
      openChatSessionIds: [],
    });
    const [one, two] = screen.getAllByTestId('inbox-row');
    expect(screen.queryByText('No project')).toBeNull();
    expect(one?.hasAttribute('data-no-place')).toBe(true);
    expect(two?.hasAttribute('data-no-place')).toBe(false);
  });

  it('a search opens every section, so nothing it finds stays hidden, and closes them again after', async () => {
    const old = item('lighthouse', 'Completed', NOW - 24 * 60 * 60_000);
    renderPanel({ items: [...items, old], openChatSessionIds: [] });
    const found = () =>
      screen.queryByRole('button', { name: /^lighthouse title/ });
    // Earlier starts folded.
    expect(found()).toBeNull();
    const search = screen.getByRole('searchbox', { name: 'Search chats' });
    fireEvent.change(search, { target: { value: 'lighthouse' } });
    await waitFor(() => expect(found()).toBeTruthy());
    fireEvent.change(search, { target: { value: '' } });
    await waitFor(() => expect(found()).toBeNull());
    expect(
      screen
        .getByRole('button', { name: /^Earlier/ })
        .getAttribute('aria-expanded'),
    ).toBe('false');
  });

  describe('focus survives a server-driven lane move', () => {
    // A move out of Running is held (useHeldLifecycles) so a blip never
    // jumps the row; the lane move — and the focus hand-off — land once the
    // hold elapses. Only timers and Date are faked: the focus hook's
    // microtask must still run.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const settleHold = () =>
      act(() => {
        vi.advanceTimersByTime(LIFECYCLE_HOLD_MS);
      });

    it('keeps focus on a row that moves Running -> Just finished (its Running lane empties)', () => {
      const running = item('moving', 'Running', NOW - 60_000);
      const other = item('other', 'Ready', NOW - 5 * 60_000);
      const view = renderPanel({
        items: [running, other],
        openChatSessionIds: [],
      });
      const rowName = /^moving title.*moving project/;
      screen.getByRole('button', { name: rowName }).focus();
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: rowName }),
      );

      // The turn ends: same row, now at rest — a different section, so the
      // focused button is unmounted and a new one mounted under Just finished.
      view.rerender(
        <ChatDockInboxPanel
          {...view.props}
          items={[{ ...running, lifecycleLabel: 'Ready' }, other]}
        />,
      );
      // Held: still under Running and still focused, no jump yet.
      expect(
        within(screen.getByRole('region', { name: /^Working/ })).getByRole(
          'button',
          { name: rowName },
        ),
      ).toBe(document.activeElement);
      settleHold();
      expect(screen.queryByRole('region', { name: /^Working/ })).toBeNull();
      const finished = screen.getByRole('region', { name: /^Just finished/ });
      expect(document.activeElement).toBe(
        within(finished).getByRole('button', { name: rowName }),
      );
    });

    it('does not steal focus back after the user deliberately blurred to the page', async () => {
      const running = item('moving', 'Running', NOW - 60_000);
      const other = item('other', 'Ready', NOW - 5 * 60_000);
      const view = renderPanel({
        items: [running, other],
        openChatSessionIds: [],
      });
      const row = screen.getByRole('button', {
        name: /^moving title.*moving project/,
      });
      row.focus();
      // Clicking non-focusable space: focus goes nowhere, no focusin.
      row.blur();
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.activeElement).toBe(document.body);

      view.rerender(
        <ChatDockInboxPanel
          {...view.props}
          items={[{ ...running, lifecycleLabel: 'Ready' }, other]}
        />,
      );
      settleHold();
      expect(
        within(
          screen.getByRole('region', { name: /^Just finished/ }),
        ).getByRole('button', { name: /^moving title.*moving project/ }),
      ).toBeTruthy();
      expect(document.activeElement).toBe(document.body);
    });

    it('still restores after a window/tab switch (focusout with the row still focused)', async () => {
      const running = item('moving', 'Running', NOW - 60_000);
      const other = item('other', 'Ready', NOW - 5 * 60_000);
      const view = renderPanel({
        items: [running, other],
        openChatSessionIds: [],
      });
      const rowName = /^moving title.*moving project/;
      const row = screen.getByRole('button', { name: rowName });
      row.focus();
      // What a window/tab switch looks like: focusout to nowhere, but the
      // element stays connected and stays document.activeElement.
      row.dispatchEvent(
        new FocusEvent('focusout', { bubbles: true, relatedTarget: null }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.activeElement).toBe(row);

      view.rerender(
        <ChatDockInboxPanel
          {...view.props}
          items={[{ ...running, lifecycleLabel: 'Ready' }, other]}
        />,
      );
      settleHold();
      expect(document.activeElement).toBe(
        within(
          screen.getByRole('region', { name: /^Just finished/ }),
        ).getByRole('button', { name: rowName }),
      );
    });

    it('falls back to the next row when the focused row disappears', () => {
      const a = item('a', 'Running', NOW - 60_000);
      const b = item('b', 'Running', NOW - 2 * 60_000);
      const view = renderPanel({ items: [a, b], openChatSessionIds: [] });
      screen.getByRole('button', { name: /^a title.*a project/ }).focus();
      view.rerender(<ChatDockInboxPanel {...view.props} items={[b]} />);
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: /^b title.*b project/ }),
      );
    });
  });

  describe('after a reload, until Station has answered', () => {
    const answer = {
      waiting: { pending: true },
      there: {},
      none: { failed: true },
    };
    const sync = (over: { pending?: boolean; failed?: boolean }) =>
      ({
        pending: false,
        failed: false,
        failedReads: [],
        retryable: true,
        updating: false,
        ...over,
      }) as unknown as React.ComponentProps<typeof ChatDockInboxPanel>['sync'];
    // What this tab saved of the chat: it knows no session, so it reads as
    // resting, and as touched when it was opened.
    const saved = {
      ...item('chat', 'Recent', NOW - 60_000),
      conversationId: 'chat',
    };
    const reported = (
      lifecycleLabel: HomeWorkItem['lifecycleLabel'],
      updatedAt = NOW - 60_000,
    ) => ({
      ...saved,
      lifecycleLabel,
      updatedAt,
      orchestrationThreadId: 'session-chat',
    });
    const draw = (
      row: HomeWorkItem,
      over: { pending?: boolean; failed?: boolean },
    ) =>
      renderPanel({
        items: [row],
        activeChatSessionId: null,
        openChatSessionIds: ['chat'],
        sync: sync(over),
      });
    /** Where the one row stands, and what it says there. */
    const stands = () => {
      const row = screen.getByTestId('inbox-row');
      return [
        row
          .closest('section')
          ?.querySelector('[data-testid="work-group-label"]')?.textContent,
        row.querySelector('.inbox-row__word')?.textContent,
      ];
    };
    beforeEach(() => sessionStorage.clear());

    it.each([
      ['Running', ['Working · 1', 'Working']],
      ['Needs attention', ['Needs you · 1', 'Needs you']],
      ['Failed', ['Just finished · 1', 'Failed']],
    ] as const)(
      'the first drawing shows a %s chat as Station last reported it',
      (label, expected) => {
        draw(reported(label), answer.there).unmount();
        draw(saved, answer.waiting);
        expect(stands()).toEqual(expected);
      },
    );

    it('an old chat that is only open here stands under Earlier, not Just finished', () => {
      draw(reported('Completed', NOW - 3 * 3_600_000), answer.there).unmount();
      draw(saved, answer.waiting);
      expect(
        screen.queryByRole('region', { name: /^Just finished/ }),
      ).toBeNull();
      expect(screen.getByRole('button', { name: 'Earlier · 1' })).toBeTruthy();
    });

    it('a chat Station never reported claims no state and no group', () => {
      draw(saved, answer.waiting);
      const row = screen.getByRole('button', { name: /^chat title/ });
      expect(row.textContent).not.toMatch(/Idle|Working|finished/);
      expect(screen.queryByTestId('inbox-row-status')).toBeNull();
      expect(
        document.querySelector('.chat-dock-inbox__section-toggle'),
      ).toBeNull();
    });

    it('Station’s answer replaces the memory at once', () => {
      draw(reported('Running'), answer.there).unmount();
      const view = draw(saved, answer.waiting);
      expect(stands()).toEqual(['Working · 1', 'Working']);
      view.rerender(
        <ChatDockInboxPanel
          {...view.props}
          items={[reported('Completed')]}
          sync={sync(answer.there)}
        />,
      );
      expect(stands()).toEqual(['Just finished · 1', 'Idle']);
    });

    it('says that it is only the last known state when the answer fails to come', () => {
      draw(reported('Running'), answer.there).unmount();
      draw(saved, answer.none);
      expect(stands()).toEqual(['Working · 1', 'Last known: Working']);
      expect(document.querySelector('.inbox-row__elapsed')).toBeNull();
    });

    it('a message this device is sending is newer than the memory', () => {
      draw(reported('Completed'), answer.there).unmount();
      draw({ ...saved, lifecycleLabel: 'Running' }, answer.waiting);
      expect(stands()).toEqual(['Working · 1', 'Working']);
    });
  });

  describe('a state’s word is written only where no heading says it', () => {
    const drawn = (title: string) =>
      screen
        .getByText(`${title} title`)
        .closest('.inbox-row')!
        .querySelector('.inbox-row__word:not(.sr-only)')?.textContent;
    const said = (title: string) =>
      screen
        .getByText(`${title} title`)
        .closest('.inbox-row')!
        .querySelector('.inbox-row__word')?.textContent;
    const work = [
      item('ask', 'Needs attention', NOW - 60_000),
      item('failed', 'Failed', NOW - 60_000),
      item('draft', 'Draft', NOW - 60_000),
    ];

    it('goes under its own heading, and stays under every other', () => {
      renderPanel({ items: work, activeChatSessionId: null });
      expect(drawn('ask')).toBeUndefined();
      expect(said('ask')).toBe('Needs you');
      expect(drawn('failed')).toBe('Failed');
      expect(drawn('draft')).toBe('Draft');
    });

    it('stays in search results', async () => {
      renderPanel({ items: work, activeChatSessionId: null });
      fireEvent.change(
        screen.getByRole('searchbox', { name: 'Search chats' }),
        {
          target: { value: 'ask' },
        },
      );
      await waitFor(() => expect(drawn('ask')).toBe('Needs you'));
    });
  });

  describe('the open chat keeps its place', () => {
    const MINUTE = 60_000;
    const rowsIn = (name: RegExp) =>
      within(screen.getByRole('region', { name }))
        .queryAllByTestId('inbox-row')
        .map((row) => row.textContent?.match(/\w+ title/)?.[0]);

    it.each(['Completed', 'Ready'] as const)(
      'a %s chat stays under Just finished after 15 minutes, and moves once another chat is open',
      (lifecycle) => {
        const open = item('open', lifecycle, NOW - 10 * MINUTE);
        const other = item('other', 'Completed', NOW - 9 * MINUTE);
        const later = NOW + 10 * MINUTE;
        const view = renderPanel({
          items: [other, open],
          activeChatSessionId: 'open',
        });
        expect(rowsIn(/^Just finished/)).toEqual(['other title', 'open title']);

        view.rerender(<ChatDockInboxPanel {...view.props} now={later} />);
        expect(rowsIn(/^Just finished/)).toEqual(['open title']);
        // Earlier is folded and holds only the other chat.
        expect(
          screen.getByRole('button', { name: 'Earlier · 1' }),
        ).toBeTruthy();
        expect(rowsIn(/^Earlier/)).toEqual([]);

        view.rerender(
          <ChatDockInboxPanel
            {...view.props}
            now={later}
            activeChatSessionId="other"
          />,
        );
        expect(screen.queryByRole('region', { name: /^Just/ })).toBeNull();
        expect(rowsIn(/^Earlier/)).toEqual(['other title']);
        fireEvent.click(screen.getByRole('button', { name: /^Earlier/ }));
        expect(rowsIn(/^Earlier/)).toEqual(['other title', 'open title']);
      },
    );

    it('keeps the headings in the same order while the row is kept', () => {
      const open = item('open', 'Completed', NOW - 10 * MINUTE);
      const other = item('other', 'Completed', NOW - MINUTE);
      const outside = {
        ...item('outside', 'Completed', NOW),
        controlMode: 'read-only-attached' as const,
      };
      writeSnooze('later', NOW + 600 * MINUTE, NOW);
      const later = NOW + 10 * MINUTE;
      const old = item('old', 'Completed', NOW - 60 * MINUTE);
      const view = renderPanel({
        items: [other, open, outside, old, item('later', 'Completed', NOW)],
        activeChatSessionId: null,
      });
      // Open, Snoozed stands between Just finished and Earlier.
      fireEvent.click(screen.getByRole('button', { name: /^Snoozed/ }));
      const headings = () =>
        screen
          .getAllByRole('region')
          .map((region) => region.getAttribute('aria-labelledby'));
      const before = headings();
      expect(before).toEqual(
        ['settled', 'snoozed', 'external', 'earlier'].map(
          (id) => `chat-dock-inbox-${id}`,
        ),
      );

      view.rerender(
        <ChatDockInboxPanel {...view.props} activeChatSessionId="open" />,
      );
      view.rerender(
        <ChatDockInboxPanel
          {...view.props}
          now={later}
          activeChatSessionId="open"
        />,
      );
      expect(rowsIn(/^Just finished/)).toEqual(['other title', 'open title']);
      expect(headings()).toEqual(before);

      view.rerender(
        <ChatDockInboxPanel
          {...view.props}
          now={later}
          activeChatSessionId="other"
        />,
      );
      expect(rowsIn(/^Just finished/)).toEqual(['other title']);
      expect(headings()).toEqual(before);
    });

    it('an old chat opened from Earlier stays there, in view when Earlier is folded', () => {
      const old = item('old', 'Completed', NOW - 60 * MINUTE);
      const view = renderPanel({ items: [old], activeChatSessionId: null });
      expect(rowsIn(/^Earlier/)).toEqual([]);
      view.rerender(
        <ChatDockInboxPanel {...view.props} activeChatSessionId="old" />,
      );
      expect(rowsIn(/^Earlier/)).toEqual(['old title']);
      expect(screen.queryByRole('region', { name: /^Just/ })).toBeNull();
    });
  });

  describe('unsent composer draft cue', () => {
    afterEach(() => {
      for (const key of ['ready', 'never-prompted', 'conv-42', 'agent:1700'])
        chatDraftsStore.clear(key);
    });

    it.each([
      { lifecycle: 'Ready', snoozed: false },
      { lifecycle: 'Running', snoozed: false },
      { lifecycle: 'Needs attention', snoozed: false },
      { lifecycle: 'Completed', snoozed: false },
      { lifecycle: 'Ready', snoozed: true },
    ] as const)(
      'marks and clears unsent text in $lifecycle work (snoozed: $snoozed)',
      ({ lifecycle, snoozed }) => {
        const ready = item('ready', lifecycle, NOW - 30 * 60_000);
        if (snoozed) writeSnooze('ready', NOW + 60_000, NOW);
        chatDraftsStore.set('ready', 'half a thought');
        renderPanel({ items: [ready], openChatSessionIds: ['ready'] });
        if (snoozed)
          fireEvent.click(screen.getByRole('button', { name: /^Snoozed/ }));
        else if (lifecycle === 'Completed' || lifecycle === 'Ready')
          fireEvent.click(screen.getByRole('button', { name: /^Earlier/ }));

        const row = screen.getByRole('button', {
          name: /^ready title.*ready project.*unsent draft/,
        });
        expect(within(row).getByTitle('Unsent draft')).not.toBeNull();

        // The cue reads the composer's own store: sending/clearing the text
        // removes it without a re-render from the host.
        act(() => chatDraftsStore.clear('ready'));
        expect(screen.queryByTestId('inbox-row-draft-marker')).toBeNull();
        expect(
          screen.getByRole('button', { name: /^ready title.*ready project/ }),
        ).not.toBeNull();
      },
    );

    it('stays in view when its group is folded, until the text is gone', () => {
      const begun = item('ready', 'Completed', NOW - 60 * 60_000);
      const other = item('other', 'Completed', NOW - 60 * 60_000);
      const draft = item('never-prompted', 'Draft', NOW - 60 * 60_000);
      chatDraftsStore.set('ready', 'half a thought');
      chatDraftsStore.set('never-prompted', 'first words');
      renderPanel({
        items: [begun, other, draft],
        activeChatSessionId: null,
        openChatSessionIds: [],
      });
      // Earlier starts folded; Not started is folded by hand.
      fireEvent.click(screen.getByRole('button', { name: /^Not started/ }));
      const rowsIn = (name: RegExp) =>
        within(screen.getByRole('region', { name }))
          .queryAllByTestId('inbox-row')
          .map((row) => row.textContent);
      expect(rowsIn(/^Earlier/)).toEqual([
        expect.stringContaining('ready title'),
      ]);
      expect(rowsIn(/^Not started/)).toEqual([]);

      act(() => chatDraftsStore.clear('ready'));
      expect(rowsIn(/^Earlier/)).toEqual([]);
    });

    it('does not bring a snoozed chat back for its unsent text', () => {
      writeSnooze('ready', NOW + 60_000, NOW);
      chatDraftsStore.set('ready', 'half a thought');
      renderPanel({
        items: [item('ready', 'Completed', NOW)],
        activeChatSessionId: null,
        openChatSessionIds: [],
      });
      expect(screen.getByRole('button', { name: /^Snoozed/ })).toBeTruthy();
      expect(screen.queryByTestId('inbox-row')).toBeNull();
    });

    it('reads the chat store key (chatSessionId), not the row id', () => {
      // Real merged rows carry a conversation id as `id` and the composer's
      // store key as `chatSessionId`; the composer writes under the latter.
      const merged = {
        ...item('conv-42', 'Ready', NOW - 30 * 60_000),
        chatSessionId: 'agent:1700',
      };
      chatDraftsStore.set('conv-42', 'text under the WRONG key');
      renderPanel({ items: [merged], openChatSessionIds: ['agent:1700'] });
      expect(screen.queryByTestId('inbox-row-draft-marker')).toBeNull();

      act(() => chatDraftsStore.set('agent:1700', 'text under the store key'));
      expect(screen.getByTestId('inbox-row-draft-marker')).not.toBeNull();
    });

    it('whitespace-only text is not a draft, and a Draft-lifecycle row keeps its single Draft chip', () => {
      const ready = item('ready', 'Ready', NOW - 30 * 60_000);
      const draft = item('never-prompted', 'Draft', NOW - 5 * 60_000);
      chatDraftsStore.set('ready', '   ');
      chatDraftsStore.set('never-prompted', 'first words');
      renderPanel({
        items: [ready, draft],
        openChatSessionIds: ['ready', 'never-prompted'],
      });
      expect(screen.queryByTestId('inbox-row-draft-marker')).toBeNull();
    });
  });

  it('keeps an unsent conversation under Not started with its draft indicator and chat action', async () => {
    const onFocusChat = vi.fn();
    const draft = item('never-prompted', 'Draft', NOW - 5 * 60_000);
    renderPanel({
      items: [...items, draft],
      openChatSessionIds: [...items, draft].map((entry) => entry.id),
      onFocusChat,
    });

    const panel = screen.getByRole('complementary', { name: 'Chats' });
    const labels = Array.from(
      panel.querySelectorAll(
        '.chat-dock-inbox__group-label, .chat-dock-inbox__section-toggle',
      ),
    ).map((node) => node.textContent?.replace(/^[+−]/, ''));
    expect(labels).toEqual([
      'Needs you · 1',
      'Working · 1',
      'Not started · 1',
      'Just finished · 1',
      'Earlier · 1',
    ]);

    const rowName = /^never-prompted title.*never-prompted project/;
    for (const live of [/^Needs you/, /^Working/]) {
      expect(
        within(screen.getByRole('region', { name: live })).queryByRole(
          'button',
          { name: rowName },
        ),
      ).toBeNull();
    }
    const drafts = screen.getByRole('region', { name: /^Not started/ });
    expect(within(drafts).getByText('Draft')).not.toBeNull();

    fireEvent.click(within(drafts).getByRole('button', { name: rowName }));
    await waitFor(() =>
      expect(onFocusChat).toHaveBeenCalledWith('never-prompted'),
    );
  });

  it('marks the active chat and focuses a clicked row', () => {
    const onFocusChat = vi.fn();
    renderPanel({ onFocusChat });

    expect(
      screen
        .getByRole('button', {
          name: /^active title.*active project/,
          current: true,
        })
        .getAttribute('aria-current'),
    ).toBe('true');

    fireEvent.click(
      screen.getByRole('button', {
        name: /^attention title.*attention project/,
      }),
    );
    expect(onFocusChat).toHaveBeenCalledWith('attention');
  });

  // archive#3687 seam 4: acknowledgement used to fire BEFORE the open,
  // unconditionally — a click whose open then failed still moved the row out
  // of "Just finished", quietly burying a session the user could not open.
  it('acknowledges the inventory version only after the open succeeded', async () => {
    const onAcknowledgeConversation = vi.fn();
    const completed: HomeWorkItem = {
      ...item('done', 'Completed', NOW - 180_000),
      conversationUpdatedAt: '2026-08-02T20:00:00.000Z',
    };
    renderPanel({ items: [completed], onAcknowledgeConversation });

    fireEvent.click(
      screen.getByRole('button', { name: /^done title.*done project/ }),
    );
    await waitFor(() =>
      expect(onAcknowledgeConversation).toHaveBeenCalledWith(completed),
    );
  });

  it('does NOT acknowledge, and reports why, when the click opened nothing (station#3687 seams 3+4)', async () => {
    const onAcknowledgeConversation = vi.fn();
    const onOpenFailed = vi.fn();
    const remote: HomeWorkItem = {
      ...item('elsewhere', 'Completed', NOW - 180_000),
      kind: 'remote-session',
      kindLabel: 'Remote session',
      environmentLabel: 'Living Room Mac',
      // A remote-session row deliberately resolves to no open action.
      chatSessionId: undefined,
      orchestrationThreadId: undefined,
    };
    renderPanel({
      items: [remote],
      onAcknowledgeConversation,
      onOpenFailed,
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: /^elsewhere title.*elsewhere project.*Station: Living Room Mac/,
      }),
    );
    await waitFor(() =>
      expect(onOpenFailed).toHaveBeenCalledWith(
        'This session lives on Living Room Mac. Open it there to continue.',
      ),
    );
    expect(onAcknowledgeConversation).not.toHaveBeenCalled();
  });

  it('a pending agent catalog reports a wait instead of bouncing to /activity (station#3687 seam 1)', async () => {
    const onOpenFailed = vi.fn();
    const onOpenSession = vi.fn();
    const rehydratable: HomeWorkItem = {
      ...item('rehydrate-me', 'Completed', NOW - 180_000),
      chatSessionId: undefined,
      orchestrationThreadId: 'thread-r',
      agentSlug: 'claude',
    };
    renderPanel({
      items: [rehydratable],
      onOpenConversation: vi.fn().mockResolvedValue(false),
      onOpenSession,
      onOpenFailed,
      agentsLoaded: false,
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: /^rehydrate-me title.*rehydrate-me project/,
      }),
    );
    await waitFor(() =>
      expect(onOpenFailed).toHaveBeenCalledWith(
        expect.stringMatching(/still loading/i),
      ),
    );
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it('moves a snoozed row into the shared Snoozed group', () => {
    renderPanel();

    openActions('active title');
    fireEvent.click(screen.getByRole('menuitem', { name: /^In 1 hour,/ }));

    const snoozedToggle = screen.getByRole('button', {
      name: 'Snoozed · 1',
    });
    fireEvent.click(snoozedToggle);

    expect(
      screen.getByRole('button', {
        name: /^active title.*active project/,
      }),
    ).not.toBeNull();
    openActions('active title');
    expect(screen.getByRole('menuitem', { name: 'Wake now' })).not.toBeNull();
  });

  it('snooze opens the duration choice; nothing is snoozed until one is chosen (D7)', () => {
    renderPanel({ items: [items[0]] });
    const snooze = screen.getByRole('button', {
      name: 'Actions for active title',
    });
    expect(snooze.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(snooze);
    // The click alone snoozed nothing: the row is still here, the store empty.
    expect(
      JSON.parse(localStorage.getItem('station.activity.snoozed') ?? '{}'),
    ).toEqual({});
    expect(
      screen.getByRole('menu', { name: 'Actions for active title' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /^In 1 hour,/ }));
    expect(
      JSON.parse(localStorage.getItem('station.activity.snoozed') ?? '{}'),
    ).toEqual({ active: NOW + 3_600_000 });
  });

  it('chooses a longer duration from the same choice', () => {
    renderPanel({ items: [items[0]] });
    openActions('active title');
    fireEvent.click(
      screen.getByRole('menuitem', { name: /^Tomorrow morning,/ }),
    );
    const tomorrow = snoozeChoices(NOW).find(
      (choice) => choice.label === 'Tomorrow morning',
    );
    expect(
      JSON.parse(localStorage.getItem('station.activity.snoozed') ?? '{}'),
    ).toEqual({ active: tomorrow?.wakeAt });
  });

  it('moves focus to the adjacent row before snoozing the focused row (#1054)', () => {
    renderPanel();
    // Needs you ("attention") reads first, Running ("active") next.
    const snooze = screen.getByRole('button', {
      name: 'Actions for attention title',
    });
    snooze.focus();

    fireEvent.click(snooze);
    fireEvent.click(screen.getByRole('menuitem', { name: /^In 1 hour,/ }));

    expect(document.activeElement).toBe(
      screen.getByRole('button', {
        name: /^active title.*active project/,
      }),
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it('moves focus to the adjacent row before dismissing the focused row (#1054)', () => {
    const onCloseChat = vi.fn();
    renderPanel({ onCloseChat });
    const close = screen.getByRole('button', {
      name: 'Actions for attention title',
    });
    close.focus();

    fireEvent.click(close);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark done' }));

    expect(onCloseChat).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', {
        name: /^attention title.*attention project/,
      }),
    ).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', {
        name: /^active title.*active project/,
      }),
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it('focuses the inbox panel when the removed row has no neighbor (#1054)', () => {
    renderPanel({ items: [items[0]], openChatSessionIds: ['active'] });
    const panel = screen.getByRole('complementary', { name: 'Chats' });
    const close = screen.getByRole('button', {
      name: 'Actions for active title',
    });
    close.focus();

    fireEvent.click(close);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark done' }));

    expect(document.activeElement).toBe(panel);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('reads each promotion store a bounded number of times as the Inbox grows', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    const reads = (size: number) => {
      const rows = Array.from({ length: size }, (_, i) => ({
        ...item('draft-' + i, 'Running', NOW),
        id: 'conversation-' + i,
        conversationId: 'conversation-' + i,
      }));
      getItem.mockClear();
      const view = renderPanel({
        items: rows,
        openChatSessionIds: [],
        activeChatSessionId: null,
      });
      const counts = [
        'station.activity.snoozed',
        'station.inbox.pinned.v1',
        'station.inbox.dismissed.v1',
      ].map(
        (key) =>
          getItem.mock.calls.filter(([name]) => name.includes(key)).length,
      );
      view.unmount();
      return counts;
    };
    const single = reads(1);
    expect(single.every((count) => count > 0)).toBe(true);
    expect(reads(20)).toEqual(single);
  });

  it('a snooze written before conversationId assignment still applies once the row is promoted to its conversationId', () => {
    const preAssignment = item('store-x', 'Running', NOW - 1000);
    const first = renderPanel({
      items: [preAssignment],
      openChatSessionIds: ['store-x'],
      activeChatSessionId: null,
    });

    openActions('store-x title');
    fireEvent.click(screen.getByRole('menuitem', { name: /^In 1 hour,/ }));
    first.unmount();

    const postAssignment: HomeWorkItem = {
      ...preAssignment,
      id: 'conv-x',
      conversationId: 'conv-x',
    };
    renderPanel({
      items: [postAssignment],
      openChatSessionIds: ['store-x'],
      activeChatSessionId: null,
    });

    const snoozedToggle = screen.getByRole('button', { name: 'Snoozed · 1' });
    fireEvent.click(snoozedToggle);
    openActions('store-x title');
    expect(screen.getByRole('menuitem', { name: 'Wake now' })).not.toBeNull();
  });

  // archive#1311 (opposite direction): reopening an EXISTING
  // Station-native/bedrock conversation re-synthesizes a fresh
  // `chatSessionId` on every reopen (`useOpenConversation`), while its `id`
  // (the conversationId) stays constant. A snooze must survive that,
  // unaffected by any chatSessionId churn — no migration call needed here,
  // since `id` never changed.
  it('a snooze on an existing conversation survives close+reopen even though chatSessionId is re-synthesized', () => {
    const beforeReopen: HomeWorkItem = {
      ...item('conv-stable', 'Running', NOW - 1000),
      chatSessionId: 'agent-1:1111',
    };
    const first = renderPanel({
      items: [beforeReopen],
      openChatSessionIds: ['agent-1:1111'],
      activeChatSessionId: null,
    });
    openActions('conv-stable title');
    fireEvent.click(screen.getByRole('menuitem', { name: /^In 1 hour,/ }));
    first.unmount();

    // Reopened: same `id` (conversationId), brand-new `chatSessionId`.
    const afterReopen: HomeWorkItem = {
      ...item('conv-stable', 'Running', NOW - 1000),
      chatSessionId: 'agent-1:2222',
    };
    renderPanel({
      items: [afterReopen],
      openChatSessionIds: ['agent-1:2222'],
      activeChatSessionId: null,
    });

    const snoozedToggle = screen.getByRole('button', { name: 'Snoozed · 1' });
    fireEvent.click(snoozedToggle);
    openActions('conv-stable title');
    expect(screen.getByRole('menuitem', { name: 'Wake now' })).not.toBeNull();
  });

  // archive#1297: "rehydrate vs navigate" must be a row-open policy, not an
  // accident of whether a live in-memory chat tab happens to exist.
  it('rehydrates a rehydratable session with no live tab instead of navigating to /activity', () => {
    const onOpenConversation = vi.fn().mockResolvedValue(true);
    const onOpenSession = vi.fn();
    const orchestrationItem: HomeWorkItem = {
      id: 'thread-1',
      kind: 'orchestration',
      kindLabel: 'Session',
      title: 'Ship the release note',
      projectLabel: 'station',
      agentLabel: 'Claude Code',
      modelLabel: 'Sonnet',
      updatedAt: NOW,
      lifecycleLabel: 'Ready',
      orchestrationThreadId: 'thread-1',
      agentSlug: 'claude-code',
      projectSlug: 'station',
      controlMode: 'station-owned',
      conversationUpdatedAt: '2020-06-15T12:00:00.000Z',
    };
    renderPanel({
      items: [orchestrationItem],
      activeChatSessionId: null,
      openChatSessionIds: [],
      onOpenConversation,
      onOpenSession,
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: /^Ship the release note.*station/,
      }),
    );

    expect(onOpenConversation).toHaveBeenCalledWith(
      'thread-1',
      'claude-code',
      'station',
      'station',
      undefined,
      '2020-06-15T12:00:00.000Z',
      undefined,
      expect.objectContaining({
        isCurrent: expect.any(Function),
        beforeFocus: expect.any(Function),
      }),
    );
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it('opens a paired-Station record in Activity and opens no chat on the peer conversation', async () => {
    const onOpenConversation = vi.fn().mockResolvedValue(true);
    const onOpenSession = vi.fn();
    const [peerItem] = buildOrchestrationItems(
      [peerRecordSummary({ displayTitle: 'Verify on the peer' })] as never,
      [],
    );
    renderPanel({
      items: [peerItem],
      activeChatSessionId: null,
      openChatSessionIds: [],
      onOpenConversation,
      onOpenSession,
    });

    fireEvent.click(
      screen.getByRole('button', { name: /^Verify on the peer/ }),
    );

    await waitFor(() =>
      expect(onOpenSession).toHaveBeenCalledWith('peer-delegation:abc'),
    );
    expect(onOpenConversation).not.toHaveBeenCalled();
  });

  it('opens session details and identifies outside work when Station cannot rehydrate', () => {
    const onOpenConversation = vi.fn();
    const onOpenSession = vi.fn();
    const readOnlyItem: HomeWorkItem = {
      id: 'thread-2',
      kind: 'orchestration',
      kindLabel: 'Session',
      title: 'Attached session',
      projectLabel: 'station',
      agentLabel: 'Claude Code',
      modelLabel: 'Sonnet',
      updatedAt: NOW,
      lifecycleLabel: 'Ready',
      orchestrationThreadId: 'thread-2',
      agentSlug: 'claude-code',
      projectSlug: 'station',
      controlMode: 'read-only-attached',
    };
    renderPanel({
      items: [readOnlyItem],
      activeChatSessionId: null,
      openChatSessionIds: [],
      onOpenConversation,
      onOpenSession,
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: /^Attached session(?=.*Claude Code)(?=.*station).*third-party session/,
      }),
    );

    expect(onOpenSession).toHaveBeenCalledWith('thread-2');
    expect(onOpenConversation).not.toHaveBeenCalled();
  });

  // The row-open policy treats every `onOpenConversation` failure alike —
  // an agent that no longer exists and a conversation whose message fetch
  // 404s/errors (archive#1312: `useOpenConversation` now reports
  // that failure instead of silently opening a permanently empty tab, see
  // `useOpenConversation.test.tsx` for the tab-teardown proof at that
  // deeper layer) both resolve `false` here, so this one component-level
  // test covers the `onOpenSession` fallback for both causes.
  it('falls back to the Activity surface when rehydrating fails (agent no longer exists)', async () => {
    const onOpenConversation = vi.fn().mockResolvedValue(false);
    const onOpenSession = vi.fn();
    const orphanedItem: HomeWorkItem = {
      id: 'thread-3',
      kind: 'orchestration',
      kindLabel: 'Session',
      title: 'Orphaned session',
      projectLabel: 'station',
      agentLabel: 'Deleted agent',
      modelLabel: 'Sonnet',
      updatedAt: NOW,
      lifecycleLabel: 'Ready',
      orchestrationThreadId: 'thread-3',
      agentSlug: 'deleted-agent',
      projectSlug: 'station',
      controlMode: 'station-owned',
    };
    renderPanel({
      items: [orphanedItem],
      activeChatSessionId: null,
      openChatSessionIds: [],
      onOpenConversation,
      onOpenSession,
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: /^Orphaned session.*station/,
      }),
    );

    await vi.waitFor(() => {
      expect(onOpenSession).toHaveBeenCalledWith('thread-3');
    });
  });

  // archive#1795: an item that somehow still reaches the panel with a
  // non-positive `updatedAt` (the upstream reduce-seed bug's exact
  // signature — a real Date.now-derived timestamp is never <= 0) must not
  // render as an implausible multi-year duration. This is the last-resort
  // display guard, independent of the home-view-model fix that keeps a real
  // item from reaching here with updatedAt <= 0 in the first place.
  it('never renders an implausible day count for a non-positive updatedAt (epoch-0 guard)', () => {
    const epochItem = item('epoch', 'Recent', 0);
    renderPanel({ items: [epochItem] });

    // Without a usable time the row counts as old, so it stands under
    // Earlier, which is folded away until it is asked for.
    fireEvent.click(screen.getByRole('button', { name: /^Earlier/ }));
    expect(
      screen.getByRole('button', { name: /^epoch title.*epoch project/ }),
    ).not.toBeNull();
    expect(screen.queryByText(/\d+d$/)).toBeNull();
    // No timestamp means no time and no "last activity": the row says Idle
    // and nothing it cannot back.
    const row = screen.getByTestId('inbox-row');
    expect(row.querySelector('.inbox-row__time')).toBeNull();
    expect(screen.getByTestId('inbox-row-status').textContent).toBe('Idle');
  });

  it('moves a collapsed Working shelf below expanded work and keeps Earlier last', () => {
    // No chat on screen: a collapsed shelf keeps the open chat's row, which
    // is covered by InboxRow.test.tsx's collapsed-section case.
    renderPanel({
      items: [...items, item('unsent', 'Draft', NOW)],
      activeChatSessionId: null,
    });
    fireEvent.click(screen.getByRole('button', { name: /^Working/ }));
    expect(
      screen.queryByRole('button', { name: /^active title.*active project/ }),
    ).toBeNull();
    const groups = screen
      .getAllByRole('region')
      .map((group) => group.getAttribute('aria-labelledby'));
    expect(groups.indexOf('chat-dock-inbox-running')).toBeGreaterThan(
      groups.indexOf('chat-dock-inbox-idle'),
    );
    expect(groups.at(-1)).toBe('chat-dock-inbox-earlier');
    fireEvent.click(screen.getByRole('button', { name: /^Working/ }));
    expect(
      screen.getByRole('button', { name: /^active title.*active project/ }),
    ).toBeTruthy();
  });

  it('arranges shelves with the keyboard menu and preserves the choice after reload', () => {
    const first = renderPanel();
    const trigger = screen.getByRole('button', {
      name: 'Arrange Working section',
    });
    trigger.focus();
    fireEvent.click(trigger);
    const up = screen.getByRole('menuitem', { name: 'Move up' });
    const down = screen.getByRole('menuitem', { name: 'Move down' });
    expect(document.activeElement).toBe(up);
    fireEvent.keyDown(up, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(down);
    fireEvent.keyDown(down, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(up);
    fireEvent.click(up);
    const expectWorkingFirst = () => {
      const working = screen.getByRole('region', { name: /^Working/ });
      const attention = screen.getByRole('region', { name: /^Needs you/ });
      expect(
        working.compareDocumentPosition(attention) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    };
    expectWorkingFirst();
    expect(
      screen
        .getByRole('button', { name: /^Earlier/ })
        .getAttribute('aria-expanded'),
    ).toBe('false');
    first.unmount();
    deviceSettingsStore.reloadFromStorage();
    renderPanel();
    expectWorkingFirst();
    fireEvent.click(screen.getByRole('button', { name: /^Working/ }));
    const collapsed = screen.getByRole('region', { name: /^Working/ });
    const attention = screen.getByRole('region', { name: /^Needs you/ });
    expect(
      attention.compareDocumentPosition(collapsed) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows Earlier until a person folds it: a list of chats at rest is never empty', () => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
    renderPanel({
      items: items.filter(({ id }) => id === 'earlier'),
      activeChatSessionId: null,
    });
    const heading = screen.getByRole('button', { name: /^Earlier/ });
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('earlier title')).toBeTruthy();
    fireEvent.click(heading);
    expect(screen.queryByText('earlier title')).toBeNull();
  });

  it('persists collapsible section state', () => {
    const first = renderPanel();
    const earlier = screen.getByRole('button', { name: /^Earlier/ });
    expect(earlier.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(earlier);
    expect(earlier.getAttribute('aria-expanded')).toBe('true');
    first.unmount();

    renderPanel();
    expect(
      screen
        .getByRole('button', { name: /^Earlier/ })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(
      screen.getByRole('button', {
        name: /^earlier title.*earlier project/,
      }),
    ).not.toBeNull();
  });

  // archive#1797: collapsing the inbox is now the caller's responsibility —
  // `ChatDock.tsx` mounts this component only while expanded, so there is no
  // in-component collapsed rail/state to render or test here any more. The
  // sole expand/collapse control lives in the dock header (archive#3309; a row
  // of its More menu since #1536 F — see
  // `ChatDockHeaderWorkspaceControls.test.tsx`'s chat-list coverage).
});

/**
 *`LIFECYCLE_CHIP_LABELS` and `HOME_LIFECYCLE_LABELS` are
 * SHARED, so adding `'Unanswerable'` for the Home row reached this panel —
 * which rendered a bare chip with none of the basis, two components away
 * from the comment insisting a bare label is not a derivation. The item
 * already carries `unanswerableNotice`; it simply was not rendered.
 */
describe('ChatDockInboxPanel answerability basis (station#1783)', () => {
  const NOTICE =
    "Unanswerable by the serving Station (no adapter for provider 'acme') — observed by station-7f3a at 2026-08-03T12:04:03.000Z.";

  function unanswerableItem(): HomeWorkItem {
    return {
      ...item('stranded', 'Unanswerable', NOW - 60_000),
      unanswerableNotice: NOTICE,
    };
  }

  it('renders the observation beside the chip, not the chip alone', () => {
    renderPanel({ items: [unanswerableItem()] });
    const notice = screen.getByTestId('inbox-row-answerability').textContent;
    expect(notice).toContain("no adapter for provider 'acme'");
    expect(notice).toContain('station-7f3a');
    expect(notice).toContain('2026-08-03T12:04:03.000Z');
  });

  it('speaks the user’s language, not the wire enum', () => {
    // Sibling chips translate where the enum is not user vocabulary
    // (`Completed` -> "Done"); `Unanswerable` was the only member leaking its
    // enum text.
    renderPanel({ items: [unanswerableItem()] });
    expect(screen.getByText('Read only')).toBeTruthy();
    expect(screen.queryByText('Unanswerable')).toBeNull();
  });

  it('control: an ordinary row renders no answerability line', () => {
    renderPanel();
    expect(screen.queryByTestId('inbox-row-answerability')).toBeNull();
  });
});

/**
 * archive#3309. The panel outlives its own collapse by one motion beat so the
 * exit can play. For that beat it is still in the DOM while the user's decision
 * to close it is already complete, and the component documents what it does
 * about that: inert. Nothing exercised either half, so the class the CSS keys
 * off and the property that removes it from the tab order and the a11y tree
 * were both promises with no test behind them.
 */
describe('ChatDockInboxPanel exit presentation (#3309)', () => {
  it('is a plain, interactive panel while it is open', () => {
    renderPanel();

    const panel = document.querySelector('.chat-dock-inbox') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.className).not.toContain('chat-dock-inbox--exiting');
    expect(panel.inert).toBe(false);
    // Still a landmark answering to its name, and still reachable.
    expect(screen.getByRole('complementary', { name: 'Chats' })).toBeTruthy();
  });

  it('is inert and marked exiting while it plays its exit', () => {
    renderPanel({ exiting: true });

    const panel = document.querySelector('.chat-dock-inbox') as HTMLElement;
    expect(panel.className).toContain('chat-dock-inbox--exiting');
    // The documented contract is "out of the tab order and out of the
    // accessibility tree, not merely faded", and `inert` is the single
    // property that delivers both. Asserted as the property rather than as an
    // absent role: jsdom does not model `inert` in its accessibility tree, so
    // a `queryByRole(...).toBeNull` here would be asserting something this
    // environment cannot evaluate — it stays visible to the role query whether
    // or not the mechanism is applied. The browser-side effect is what
    // tests/mobile-chat-composer.spec.ts can see; what this pins is that the
    // component actually applies it.
    expect(panel.inert).toBe(true);
    // Still rendered, deliberately — that is what makes the exit visible.
    expect(document.querySelector('.chat-dock-inbox')).toBeTruthy();
  });

  it('drops both again if the panel is reopened mid-exit', () => {
    const { rerender } = renderPanel({ exiting: true });
    expect(
      (document.querySelector('.chat-dock-inbox') as HTMLElement).inert,
    ).toBe(true);

    rerender(
      <ChatDockInboxPanel
        items={items}
        activeChatSessionId="active"
        openChatSessionIds={items.map((entry) => entry.id)}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
        exiting={false}
      />,
    );

    const panel = document.querySelector('.chat-dock-inbox') as HTMLElement;
    expect(panel.className).not.toContain('chat-dock-inbox--exiting');
    expect(panel.inert).toBe(false);
  });

  it('lets only a row that arrives after the list drew rows enter', () => {
    const { rerender, props } = renderPanel();
    const arriving = () =>
      Array.from(
        document.querySelectorAll('.inbox-row--arriving'),
        (row) => row.textContent ?? '',
      );
    // The list opens with its rows shown: none replays an entrance.
    expect(document.querySelectorAll('.inbox-row').length).toBeGreaterThan(0);
    expect(arriving()).toEqual([]);

    const newcomer = item('newcomer', 'Running', NOW - 30_000);
    rerender(
      <ChatDockInboxPanel
        {...props}
        items={[newcomer, ...items]}
        openChatSessionIds={[newcomer, ...items].map((entry) => entry.id)}
      />,
    );
    const entered = arriving();
    expect(entered).toHaveLength(1);
    expect(entered[0]).toContain('newcomer title');
  });

  describe('resync', () => {
    it('offers retry when the first load of chats fails', () => {
      const retry = vi.fn();
      renderPanel({
        items: [],
        sync: {
          failed: true,
          pending: false,
          updating: false,
          refresh: { phase: 'idle', recovering: false, run: retry },
        },
      });
      expect(screen.getByRole('alert').textContent).toContain(
        "Couldn't load your chats",
      );
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(retry).toHaveBeenCalledExactlyOnceWith(true);
    });

    it('says the list is the last known one when its read failed, and Refresh re-reads it', () => {
      const onRefresh = vi.fn();
      renderPanel({
        sync: {
          failed: true,
          pending: false,
          updating: false,
          refresh: { phase: 'idle', recovering: false, run: onRefresh },
        },
      });
      expect(screen.getByRole('alert').textContent).toContain(
        "Couldn't refresh your chats",
      );
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(onRefresh).toHaveBeenCalledExactlyOnceWith(true);
    });

    it('a refresh that failed is said once, in the list: the toolbar status stays empty', () => {
      renderPanel({
        sync: {
          failed: false,
          pending: false,
          updating: false,
          heldSince: new Date(2026, 11, 5, 16, 52).getTime(),
          refresh: { phase: 'failed', recovering: false, run: vi.fn() },
        },
      });
      const status = document.querySelector('.list-refresh__status');
      expect(status).not.toBeNull();
      expect(status?.textContent).toBe('');
      expect(document.querySelector('.list-refresh__pill')).toBeNull();
    });

    it('a failed read that is already re-reading offers no second Retry', () => {
      const onRefresh = vi.fn();
      renderPanel({
        sync: {
          failed: true,
          pending: false,
          updating: false,
          refresh: { phase: 'refreshing', recovering: true, run: onRefresh },
        },
      });
      const retry = screen.getByRole('button', { name: 'Retrying…' });
      expect(retry).toHaveProperty('disabled', true);
      fireEvent.click(retry);
      expect(onRefresh).not.toHaveBeenCalled();
    });

    it('a retry whose start clears the failure keeps its notice until the re-read settles', () => {
      const onRefresh = vi.fn();
      renderPanel({
        sync: {
          failed: false,
          pending: false,
          updating: false,
          refresh: { phase: 'refreshing', recovering: true, run: onRefresh },
        },
      });
      expect(screen.getByRole('alert').textContent).toContain(
        "Couldn't refresh your chats",
      );
      expect(screen.getByRole('button', { name: 'Retrying…' })).toHaveProperty(
        'disabled',
        true,
      );
    });

    it('a healthy list shows no refresh control at all', () => {
      renderPanel({
        sync: {
          failed: false,
          pending: false,
          updating: false,
          refresh: { phase: 'idle', recovering: false, run: vi.fn() },
        },
      });
      expect(
        screen.queryByRole('button', { name: /Retry|Refresh/ }),
      ).toBeNull();
    });
  });

  describe('offline', () => {
    const goOffline = () =>
      vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    // The note's label depends on the day it is read: the fixture's answer
    // arrived on Dec 5, 2026, so the clock stands on that day.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 11, 5, 18, 0));
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    /** The line for an unreachable Station stands by, empty, until there is one. */
    const said = () =>
      screen
        .getAllByRole('status')
        .map(({ textContent }) => textContent)
        .filter(Boolean);

    it('an empty list says it is offline, with no time for rows it never held', () => {
      goOffline();
      renderPanel({
        items: [],
        sync: {
          failed: false,
          pending: false,
          updating: false,
          // An empty answer has a time too, but nothing on screen to date.
          heldSince: new Date(2026, 11, 5, 16, 52).getTime(),
        },
      });
      expect(said()).toEqual(['Offline']);
      expect(document.querySelector('.empty')).toBeNull();
    });

    it('held rows from an earlier day name the day: "Offline · from Dec 5, 4:52 PM"', () => {
      goOffline();
      vi.setSystemTime(new Date(2026, 11, 6, 9, 0));
      renderPanel({
        sync: {
          failed: false,
          pending: false,
          updating: false,
          heldSince: new Date(2026, 11, 5, 16, 52).getTime(),
        },
      });
      expect(screen.getByText('Offline · from Dec 5, 4:52 PM')).toBeTruthy();
    });

    it('a list that has rows keeps them and marks them offline', () => {
      goOffline();
      renderPanel({
        sync: {
          failed: false,
          pending: false,
          updating: false,
          heldSince: new Date(2026, 11, 5, 16, 52).getTime(),
        },
      });
      expect(screen.getByText(/^Offline · from 4:52/)).toBeTruthy();
      expect(screen.getByText('active title')).toBeTruthy();
    });

    it('Offline takes precedence over an earlier failure', () => {
      goOffline();
      renderPanel({
        items: [],
        sync: {
          failed: true,
          pending: false,
          updating: false,
          heldSince: new Date(2026, 11, 5, 16, 52).getTime(),
          refresh: { phase: 'idle', recovering: false, run: vi.fn() },
        },
      });
      expect(said()).toEqual(['Offline']);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(document.querySelector('.empty')).toBeNull();
    });

    it('a refusal Retry cannot fix shows the failure and no Retry', () => {
      renderPanel({
        sync: {
          failed: true,
          pending: false,
          updating: false,
          retryable: false,
          refresh: { phase: 'idle', recovering: false, run: vi.fn() },
        },
      });
      expect(screen.getByRole('alert').textContent).toContain(
        "Couldn't refresh your chats",
      );
      expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    });

    it('an empty list says "No chats yet", with no second line', () => {
      renderPanel({
        items: [],
        sync: { failed: false, pending: false, updating: false },
      });
      expect(screen.getByText('No chats yet')).toBeTruthy();
      expect(document.querySelector('.empty__description')).toBeNull();
    });

    it('online, an empty list that answered is still an empty state', () => {
      renderPanel({
        items: [],
        sync: { failed: false, pending: false, updating: false },
      });
      expect(document.querySelector('.empty')).not.toBeNull();
      expect(screen.queryByText(/Offline/)).toBeNull();
    });
  });

  describe('the bar and the end of the list', () => {
    it('search, the filter inside it and New chat are one line', () => {
      renderPanel({ onNewChat: vi.fn() });
      const bar = document.querySelector('.chat-list-bar') as HTMLElement;
      const field = bar.querySelector('.chat-list-bar__field') as HTMLElement;
      expect(
        within(field).getByRole('searchbox', { name: 'Search chats' }),
      ).toBeTruthy();
      expect(
        within(field).getByRole('button', { name: 'Filter chats' }),
      ).toBeTruthy();
      expect(
        within(bar)
          .getAllByRole('button')
          .map((button) => button.getAttribute('aria-label')),
      ).toEqual(['Filter chats', 'New chat']);
    });

    it('a filter is named on its chip, and one press shows every chat again', () => {
      renderPanel({
        items: items.map((entry) => ({
          ...entry,
          projectSlug: entry.projectLabel.replaceAll(' ', '-'),
        })),
      });
      expect(
        screen.queryByRole('button', { name: 'Show all chats' }),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Filter chats' }));
      fireEvent.click(
        screen.getByRole('menuitemradio', { name: 'active project' }),
      );
      expect(
        screen.getByRole('button', { name: 'Filter chats: active project' })
          .textContent,
      ).toBe('active project');
      expect(screen.getByText('active title')).toBeTruthy();
      expect(screen.queryByText('attention title')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Show all chats' }));
      expect(screen.getByText('attention title')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Filter chats' })).toBeTruthy();
    });

    it('Arrow down in the search field goes to the first chat, Escape clears it', () => {
      renderPanel();
      const search = screen.getByRole<HTMLInputElement>('searchbox', {
        name: 'Search chats',
      });
      fireEvent.change(search, { target: { value: 'title' } });
      fireEvent.keyDown(search, { key: 'Escape' });
      expect(search.value).toBe('');
      fireEvent.keyDown(search, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(
        document.querySelector('.chat-dock-inbox__item'),
      );
    });

    it('⌘O puts the cursor in the search field once', () => {
      const onSearchFocused = vi.fn();
      renderPanel({ searchRequested: true, onSearchFocused });
      expect(document.activeElement).toBe(
        screen.getByRole('searchbox', { name: 'Search chats' }),
      );
      expect(onSearchFocused).toHaveBeenCalledOnce();
    });
  });

  it('shows the project beside the title and one recency for an idle chat', () => {
    renderPanel({ items: [item('idle', 'Ready', NOW - 60_000)] });
    const row = screen.getByRole('button', { name: /^idle title/ });
    expect(within(row).getByText('idle project')).toBeTruthy();
    // Without a mark for the agent, its name is still read out.
    expect(row.textContent).toContain('idle agent');
    expect(within(row).getAllByText('1m ago')).toHaveLength(1);
  });
});

it('filters Chats by a known PR state without matching an unknown check', () => {
  const pullRequest = {
    provider: 'github',
    host: 'github.com',
    repository: { owner: 'acme', name: 'team' },
    source: 'explicit' as const,
    ref: '17',
    observedAt: '2026-11-25T15:00:00Z',
    status: {
      state: 'current' as const,
      title: 'Fix a check',
      pullRequestState: 'OPEN',
    },
  };
  const workFacts = new Map<string, WorkFacts>([
    [
      'active',
      {
        pullRequests: [
          {
            ...pullRequest,
            status: { ...pullRequest.status, checks: 'failing' },
          },
        ],
      },
    ],
    ['attention', { pullRequests: [{ ...pullRequest, ref: '18' }] }],
  ]);
  renderPanel({ workFacts });
  const choose = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: /^Filter chats/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name }));
  };
  choose('PR failing');
  expect(screen.getByText('active title')).toBeTruthy();
  expect(screen.queryByText('attention title')).toBeNull();
  choose('PR ready to land');
  expect(screen.queryByText('active title')).toBeNull();
  expect(screen.queryByText('attention title')).toBeNull();
});
