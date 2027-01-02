// @vitest-environment jsdom
import {
  type AttentionItem,
  type NeedsYou,
  needsYou,
} from '@kontourai/station-contracts/attention';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { createRef, useMemo } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import { withOpenRequests } from '../components/chat-dock/row-requests';
import { needsYouOnThisDevice } from '../components/notifications/needs-you-here';
import { publishStationReachability } from '../hooks/useOwnFailure';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { takeShowUnsent } from '../lib/showUnsent';
import { writeSnooze } from '../utils/activity-snooze-store';
import { dismissInboxItem } from '../utils/inbox-dismissal-store';
import { pinInboxItem, unpinInboxItem } from '../utils/inbox-pin-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import type { WorkFactsById } from '../views/home/work-facts';
import { renderChatList as render } from './helpers/chat-list-providers';

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const NOW = Date.now();
const at = new Date(NOW).toISOString();
const DAY = 24 * 60 * 60_000;

const question = (sessionId: string): AttentionItem => ({
  id: `needs_input:${sessionId}`,
  kind: 'needs_input',
  title: 'Which ferry?',
  createdAt: at,
  updatedAt: at,
  sessionId,
  openHref: '/',
  source: { threadId: sessionId },
});
const chat = (
  id: string,
  title: string,
  extra: Partial<HomeWorkItem> = {},
): HomeWorkItem => ({
  id,
  conversationId: id,
  kind: 'orchestration',
  kindLabel: 'Conversation',
  title,
  projectLabel: 'Island guide',
  agentLabel: 'Scout',
  modelLabel: 'Model not reported',
  lifecycleLabel: 'Completed',
  updatedAt: NOW - 60_000,
  ...extra,
});
const ferry = chat('ferry', 'Ferry times');
const museum = chat('museum', 'Museum hours', { updatedAt: NOW - 120_000 });
const asking = (...ids: string[]) => needsYou({ items: ids.map(question) });

/** The list as the dock feeds it: one read of the bell for rows and heading. */
function List({
  items,
  needs,
  facts,
  phone,
}: {
  items: HomeWorkItem[];
  needs: NeedsYou;
  facts?: WorkFactsById;
  phone?: boolean;
}) {
  const workFacts = useMemo(
    () => withOpenRequests(items, facts ?? new Map(), needs),
    [items, facts, needs],
  );
  const common = {
    now: NOW,
    workFacts,
    needs,
    activeChatSessionId: null,
    openChatSessionIds: [],
    onFocusChat: vi.fn(),
    onOpenConversation: vi.fn(),
    onOpenSession: vi.fn(),
    onCloseChat: vi.fn(),
  };
  return phone ? (
    <MobileInboxPanel
      {...common}
      open
      tasks={items}
      triggerRef={createRef<HTMLButtonElement>()}
      onClose={vi.fn()}
    />
  ) : (
    <ChatDockInboxPanel {...common} items={items} />
  );
}

const sections = () =>
  screen
    .getAllByTestId('work-group-label')
    .map((label) => label.textContent as string);
const under = (heading: RegExp) =>
  within(screen.getByRole('region', { name: heading }));
const row = (name: RegExp) => screen.getByRole('button', { name });
const scroller = () =>
  document.querySelector<HTMLElement>(
    '.chat-dock-inbox__scroll, .mobile-inbox__list',
  )!;
const mouse = (type: 'pointerenter' | 'pointermove' | 'pointerleave') =>
  act(() => {
    scroller().dispatchEvent(new PointerEvent(type, { pointerType: 'mouse' }));
  });
const finger = (type: 'touchstart' | 'touchend', touches: number) =>
  act(() => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'touches', { value: { length: touches } });
    scroller().dispatchEvent(event);
  });

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  // Pinning is still one of the developer tools.
  deviceSettingsStore.merge({
    developerToolsEnabled: true,
    experimentalInboxRowActionsEnabled: true,
  });
});

describe.each([{ phone: false }, { phone: true }])(
  'a pinned chat that asks something (phone $phone)',
  ({ phone }) => {
    test('stands under Needs you with its pin while it asks, then is back under Pinned', () => {
      pinInboxItem(ferry);
      pinInboxItem(museum);
      const list = (needs: NeedsYou) => (
        <List items={[ferry, museum]} needs={needs} phone={phone} />
      );
      const view = render(list(asking()));
      expect(sections()).toEqual(['Pinned · 2']);

      view.rerender(list(asking('ferry')));
      expect(sections()).toEqual(['Pinned · 1', 'Needs you · 1']);
      const waiting = under(/^Needs you/).getByRole('button', {
        name: /^Ferry times/,
      });
      expect(waiting.textContent).toMatch(/Pinned/);
      expect(under(/^Pinned/).queryByText('Ferry times')).toBeNull();

      view.rerender(list(asking()));
      expect(sections()).toEqual(['Pinned · 2']);
    });

    test('leaves no empty Pinned heading when it was the only one', () => {
      pinInboxItem(ferry);
      render(<List items={[ferry]} needs={asking('ferry')} phone={phone} />);
      expect(sections()).toEqual(['Needs you · 1']);
    });

    test('changes place only once the finger has left the list, and says so at once', () => {
      pinInboxItem(ferry);
      const list = (needs: NeedsYou) => (
        <List items={[ferry, museum]} needs={needs} phone={phone} />
      );
      const view = render(list(asking()));
      expect(sections()[0]).toBe('Pinned · 1');

      finger('touchstart', 1);
      view.rerender(list(asking('ferry')));
      expect(sections()[0]).toBe('Pinned · 1');
      expect(sections().join()).not.toMatch(/Needs you/);
      expect(row(/^Ferry times/).textContent).toMatch(/Needs you/);

      finger('touchend', 0);
      expect(sections()[0]).toBe('Needs you · 1');
      expect(sections().join()).not.toMatch(/Pinned/);

      // Answered while they are in the list: the same, the other way round.
      finger('touchstart', 1);
      view.rerender(list(asking()));
      expect(sections()[0]).toBe('Needs you');
      expect(row(/^Ferry times/).textContent).not.toMatch(/Needs you/);
      finger('touchend', 0);
      expect(sections()[0]).toBe('Pinned · 1');
    });
  },
);

// A list that opens under a resting mouse gets only the second event.
test.each(['pointerenter', 'pointermove'] as const)(
  'no row changes place under the mouse (%s)',
  (arrives) => {
    const pier = chat('pier', 'Pier map', { updatedAt: NOW - 180_000 });
    const items = [ferry, museum, pier];
    const view = render(<List items={items} needs={asking()} />);
    mouse(arrives);
    const bus = chat('bus', 'Bus routes', { updatedAt: NOW });
    view.rerender(
      <List items={[bus, ...items]} needs={asking('museum', 'ferry')} />,
    );
    expect(sections()).toEqual(['Just finished · 4']);
    expect(
      under(/^Just finished/)
        .getAllByText(/^(Bus routes|Ferry times|Museum hours|Pier map)$/)
        .map((title) => title.textContent),
    ).toEqual(['Bus routes', 'Ferry times', 'Museum hours', 'Pier map']);
    mouse('pointerleave');
    expect(sections()).toEqual(['Needs you · 2', 'Just finished · 2']);
  },
);

test('no row changes place while the keyboard is in the list', () => {
  const list = (needs: NeedsYou) => (
    <List items={[ferry, museum]} needs={needs} />
  );
  const view = render(list(asking()));
  act(() => row(/^Museum hours/).focus());
  view.rerender(list(asking('museum')));
  expect(sections()).toEqual(['Just finished · 2']);
  act(() => (document.activeElement as HTMLElement).blur());
  expect(sections()).toEqual(['Needs you · 1', 'Just finished · 1']);
});

test('what the person does themselves takes effect at once, also under the mouse', () => {
  const list = (needs: NeedsYou) => (
    <List items={[ferry, museum]} needs={needs} />
  );
  const view = render(list(asking('ferry')));
  mouse('pointerenter');
  act(() => {
    writeSnooze('ferry', NOW + DAY, NOW);
  });
  view.rerender(list(asking()));
  expect(sections().join()).not.toMatch(/Needs you/);
  expect(sections()).toContain('Snoozed · 1');
});

test('a chat whose helper also asks is one row that says how many questions', () => {
  const helper = chat('helper', 'Ferry prices');
  render(
    <List
      items={[ferry, helper]}
      facts={new Map([['helper', { runRootId: 'ferry' }]])}
      needs={asking('ferry', 'helper')}
    />,
  );
  // Both chats need the person, and the bell counts both.
  expect(sections()).toEqual(['Needs you · 2']);
  const [said] = under(/^Needs you/).getAllByText('2 questions');
  expect(said.className).not.toContain('sr-only');
});

test('a Task and its own chat are one in the heading, and the question stands at the chat', () => {
  const task = chat('task', 'Plan the ferry day', {
    kind: 'task',
    kindLabel: 'Task · Needs you',
    conversationId: undefined,
    lifecycleLabel: 'Needs attention',
    taskSessionId: 'ferry',
  });
  render(<List items={[task, ferry]} needs={asking('ferry')} />);
  expect(sections()[0]).toBe('Needs you · 1');
  expect(under(/^Needs you/).getByText('Ferry times')).toBeTruthy();
  expect(under(/^Needs you/).queryByText('Plan the ferry day')).toBeNull();
});

test('a Task that asks nothing is under Earlier while it is blocked, and under Just finished when it is up for review', () => {
  const task = (id: string, title: string, word: string) =>
    chat(id, title, {
      kind: 'task',
      kindLabel: `Task · ${word}`,
      conversationId: undefined,
      lifecycleLabel: 'Needs attention',
      taskSessionId: `${id}-run`,
    });
  const blocked = task('boat', 'Book the boat', 'Marked blocked');
  const review = task('guide', 'Write the guide', 'Marked for review');
  render(<List items={[blocked, review, museum]} needs={asking()} />);
  expect(sections()).toEqual(['Just finished · 2', 'Earlier · 1']);
  expect(
    under(/^Just finished/).getByRole('button', {
      name: /^Open task Write the guide .*Marked for review/,
    }),
  ).toBeTruthy();
  const boat = () =>
    screen.queryByRole('button', {
      name: /^Open task Book the boat .*Marked blocked/,
    });
  // Earlier starts folded.
  if (!boat())
    act(() => screen.getByRole('button', { name: /^Earlier/ }).click());
  expect(boat()).toBeTruthy();
});

test('until the bell has answered, a row’s own state stands', () => {
  const waiting = { ...ferry, lifecycleLabel: 'Needs attention' as const };
  const view = render(<List items={[waiting]} needs={needsYou(undefined)} />);
  expect(sections()).toEqual(['Needs you · 1']);
  // The bell has nothing for it, for example because it was set aside there:
  // then its row does not say so either.
  view.rerender(<List items={[waiting]} needs={asking()} />);
  expect(sections().join()).not.toMatch(/Needs you/);
  expect(row(/^Ferry times/).textContent).toMatch(/Waiting/);
  expect(row(/^Ferry times/).textContent).not.toMatch(/Needs you/);
});

test('a chat marked done that still asks stays until it is answered', () => {
  dismissInboxItem(ferry, undefined, undefined);
  const list = (needs: NeedsYou) => (
    <List items={[ferry, museum]} needs={needs} />
  );
  const view = render(list(asking('ferry')));
  expect(sections()[0]).toBe('Needs you · 1');
  expect(row(/^Ferry times/)).toBeTruthy();
  view.rerender(list(asking()));
  expect(screen.queryByRole('button', { name: /^Ferry times/ })).toBeNull();
});

describe('a chat with a message that was not sent', () => {
  const unsent = (...clientTurnIds: string[]): AttentionItem => ({
    id: 'message-delivery:ferry',
    kind: 'message-delivery',
    title: 'Ferry times',
    createdAt: at,
    updatedAt: at,
    sessionId: 'ferry',
    conversationId: 'ferry',
    count: clientTurnIds.length,
    notSent: clientTurnIds.length,
    source: { threadId: 'ferry', clientTurnIds },
    openHref: '/',
  });
  const list = (...items: AttentionItem[]) => (
    <List items={[ferry, museum]} needs={needsYou({ items })} />
  );

  test('says so under Needs you, until the message is gone', () => {
    const view = render(list(unsent('one', 'two')));
    expect(sections()).toEqual(['Needs you · 1', 'Just finished · 1']);
    const said = under(/^Needs you/).getByText('Not sent');
    expect(said.className).not.toContain('sr-only');
    expect(said.closest('.inbox-row__status')?.getAttribute('data-tone')).toBe(
      'broken',
    );
    // Two messages are not two questions.
    expect(screen.queryByText('2 questions')).toBeNull();
    view.rerender(list());
    expect(screen.queryByText('Not sent')).toBeNull();
    expect(sections()).toEqual(['Just finished · 2']);
  });

  test('that also asks something says both', () => {
    render(list(question('ferry'), unsent('one')));
    const waiting = under(/^Needs you/).getByRole('button', {
      name: /^Ferry times/,
    });
    expect(
      within(waiting).getByText('Needs you', { selector: '.inbox-row__word' })
        .className,
    ).not.toContain('sr-only');
    expect(under(/^Needs you/).getByText('Not sent')).toBeTruthy();
    expect(screen.queryByText('2 questions')).toBeNull();
  });
});

describe('a chat asked in a channel', () => {
  const asked: WorkFactsById = new Map([
    [
      'ferry',
      {
        askedIn: {
          kind: 'channel',
          projectSlug: 'island',
          channelId: 'general',
          messageId: 'question',
        },
      },
    ],
  ]);
  const list = (needs: NeedsYou, facts: WorkFactsById | undefined = asked) => (
    <List items={[ferry, museum]} needs={needs} facts={facts} />
  );
  const ferryRow = () => screen.queryByRole('button', { name: /^Ferry times/ });

  test('is not in the list, and is once the person has written in it', () => {
    const view = render(list(asking()));
    expect(ferryRow()).toBeNull();
    expect(row(/^Museum hours/)).toBeTruthy();
    view.rerender(list(asking(), new Map()));
    expect(ferryRow()).toBeTruthy();
  });

  test('stands under Needs you while it asks, and leaves only after the finger', () => {
    const view = render(list(asking('ferry')));
    expect(sections()).toEqual(['Needs you · 1', 'Just finished · 1']);
    finger('touchstart', 1);
    view.rerender(list(asking()));
    expect(sections()).toEqual(['Needs you', 'Just finished · 1']);
    finger('touchend', 0);
    expect(sections()).toEqual(['Just finished · 1']);
    expect(ferryRow()).toBeNull();
  });

  test('stays where the person pinned or snoozed it', () => {
    pinInboxItem(ferry);
    const view = render(list(asking()));
    expect(under(/^Pinned/).getByText('Ferry times')).toBeTruthy();
    view.unmount();
    act(() => unpinInboxItem(ferry));
    writeSnooze('ferry', NOW + DAY, NOW);
    render(list(asking()));
    expect(sections()).toContain('Snoozed · 1');
  });

  test('is found by search', async () => {
    render(list(asking()));
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'ferry' },
    });
    expect(
      await screen.findByRole('button', { name: /^Ferry times/ }),
    ).toBeTruthy();
  });
});

test('a snoozed chat that asks says so on its row, with its time, and counts nowhere', () => {
  const waiting = { ...ferry, lifecycleLabel: 'Needs attention' as const };
  writeSnooze('ferry', NOW + DAY, NOW);
  // Snoozed, its question is out of the bell's read.
  render(<List items={[waiting, museum]} needs={asking()} phone />);
  expect(sections().join()).not.toMatch(/Needs you/);
  const snoozed = screen.queryByText(/^Asks you something · until/);
  if (!snoozed)
    act(() => screen.getByRole('button', { name: /^Snoozed/ }).click());
  expect(
    under(/^Snoozed/).getByText(/^Asks you something · until tomorrow/),
  ).toBeTruthy();
});

test('a question somebody else has to answer is waiting, and counts nowhere for a reader', () => {
  const waiting = { ...ferry, lifecycleLabel: 'Needs attention' as const };
  const needs = needsYou({
    items: [{ ...question('ferry'), viewerCanAct: false }],
  });
  expect(needs).toMatchObject({ requests: 0, chats: 0 });
  render(<List items={[waiting, museum]} needs={needs} phone />);
  expect(sections().join()).not.toMatch(/Needs you/);
  const status = within(row(/^Ferry times/)).getByTestId('inbox-row-status');
  expect(status.textContent).toBe('Waiting');
  // Amber is only for whoever can act.
  expect(status.dataset.tone).not.toBe('attention');
});

describe('a chat with a message this device could not send', () => {
  const unsent = (sessionId: string) => ({
    id: `m:${sessionId}`,
    sessionId,
    text: 'And the last boat back?',
    why: 'Not sent · only on this device',
    at: NOW,
  });
  const needs = (asks: string[], ...chats: string[]) =>
    needsYouOnThisDevice({ items: asks.map(question) }, chats.map(unsent));

  test('says so under Needs you, also when it was snoozed, and the heading counts it once', () => {
    writeSnooze('museum', NOW + DAY, NOW);
    const list = (asked: ReturnType<typeof needs>) => (
      <List items={[ferry, museum]} needs={asked} />
    );
    const view = render(list(needs([], 'ferry', 'museum', 'museum')));
    expect(sections()).toEqual(['Needs you · 2']);
    for (const name of [/^Ferry times/, /^Museum hours/])
      expect(row(name).textContent).toMatch(/Not sent/);
    // Sent or removed: the chats are back where they were.
    view.rerender(list(needs([])));
    expect(sections().join()).not.toMatch(/Needs you/);
    expect(sections()).toContain('Snoozed · 1');
  });

  test('that also asks something says both, and is still one', () => {
    render(<List items={[ferry]} needs={needs(['ferry'], 'ferry')} />);
    expect(sections()).toEqual(['Needs you · 1']);
    const said = row(/^Ferry times/).textContent;
    expect(said).toMatch(/Needs you/);
    expect(said).toMatch(/Not sent/);
  });

  test.each([false, true])(
    'pressing it asks for the message; any other row does not (phone %s)',
    (phone) => {
      render(
        <List
          items={[ferry, museum]}
          needs={needs([], 'ferry')}
          phone={phone}
        />,
      );
      act(() => row(/^Museum hours/).click());
      expect(takeShowUnsent('museum', 'museum')).toBe(false);
      act(() => row(/^Ferry times/).click());
      expect(takeShowUnsent('ferry', 'ferry')).toBe(true);
    },
  );
});

test.each([false, true])(
  'an unreachable Station is said once to a screen reader (phone %s)',
  (phone) => {
    render(<List items={[ferry]} needs={asking('ferry')} phone={phone} />);
    const said = 'Station can’t be reached. You can answer when it’s back.';
    try {
      expect(screen.queryByText(said)).toBeNull();
      act(() => publishStationReachability(false, undefined, true));
      expect(screen.getAllByText(said)).toHaveLength(1);
      act(() => publishStationReachability(true));
      expect(screen.queryByText(said)).toBeNull();
    } finally {
      act(() => publishStationReachability(true));
    }
  },
);
