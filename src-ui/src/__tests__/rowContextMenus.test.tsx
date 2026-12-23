/** @vitest-environment jsdom */

/**
 * A right-click on the rows people use most opens the menu the row already
 * has, with the same rows and the same refusals. Each case renders the real
 * row, so one that stops wiring the gesture fails here.
 */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  createEvent,
  fireEvent,
  render as renderUI,
  screen,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const navigate = vi.hoisted(() => vi.fn());
const run = vi.hoisted(() => ({ start: vi.fn(), pending: false }));
const agents = vi.hoisted(() => ({ list: [] as unknown[] }));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgentsQuery: () => ({
    data: agents.list,
    isSuccess: true,
    refetch: vi.fn(),
  }),
  useEngineConnectionsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({ data: [] }),
  useIntegrationsQuery: () => ({}),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEngineAccountsQuery: () => ({}),
}));
vi.mock('../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigation: () => ({ navigate }),
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => null }));
vi.mock('../hooks/useACPConnections', () => ({
  useUnregisteredACPConnections: () => ({}),
}));
vi.mock('../hooks/useManagedEngines', () => ({
  useManagedEngineStateFor: () => () => undefined,
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));
vi.mock('../views/schedule/useRunNow', () => ({
  useRunNow: () => ({ ...run, state: { kind: 'idle' }, ranFailed: null }),
}));

import { InboxRow } from '../components/chat-dock/ChatDockInboxRows';
import { InboxTaskRow } from '../components/chat-dock/InboxTaskRow';
import { NotificationHistoryRow } from '../components/notifications/NotificationHistoryRow';
import { PageFrame } from '../components/page-frame';
import { AgentsListPage } from '../views/agent-editor/AgentsListPage';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { ScheduleAutomationList } from '../views/schedule/ScheduleAutomationList';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');

function render(node: ReactElement) {
  return renderUI(node, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>
        {children}
      </QueryClientProvider>
    ),
  });
}

function rightClick(target: Element): boolean {
  const event = createEvent.contextMenu(target, {
    button: 2,
    clientX: 40,
    clientY: 50,
  });
  fireEvent(target, event);
  return event.defaultPrevented;
}

const rows = (name: string) =>
  within(screen.getByRole('menu', { name }))
    .getAllByRole('menuitem')
    .map((row) => row.firstChild?.textContent);

const chat: HomeWorkItem = {
  id: 'chat:one',
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: 'Fix the dock',
  projectLabel: 'Station',
  agentLabel: 'Claude Code',
  modelLabel: 'Sonnet',
  updatedAt: NOW - 60_000,
  lifecycleLabel: 'Completed',
  chatSessionId: 'one',
};

beforeEach(() => {
  vi.clearAllMocks();
  run.pending = false;
  agents.list = [];
});
afterEach(cleanup);

describe('a chat row, with no preview on', () => {
  const row = (props: Partial<React.ComponentProps<typeof InboxRow>> = {}) =>
    render(
      <InboxRow
        item={chat}
        now={NOW}
        isCurrent={false}
        isSnoozed={false}
        hoverCard={false}
        onActivate={vi.fn()}
        {...props}
      />,
    );

  test('a right-click lists what its ⋯ lists, and does not open the chat', () => {
    const onActivate = vi.fn();
    const done = vi.fn();
    row({
      onActivate,
      onSnoozeWake: vi.fn(),
      done: { done: false, onSelect: done } as never,
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for Fix the dock' }),
    );
    const listed = within(screen.getByRole('menu'))
      .getAllByRole('menuitem')
      .map((item) => item.querySelector('.row-menu__label')?.textContent);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    const open = screen.getByRole('button', { name: /^Fix the dock/ });
    expect(rightClick(open)).toBe(true);
    expect(rows('Actions for Fix the dock')).toEqual(listed);
    expect(listed).toContain('Mark done');
    expect(screen.getByText('Snooze until')).toBeTruthy();
    expect(onActivate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark done' }));
    expect(done).toHaveBeenCalledTimes(1);
  });

  test('Shift+F10 opens it and Escape returns focus to the row', () => {
    row({ onSnoozeWake: vi.fn() });
    const open = screen.getByRole('button', { name: /^Fix the dock/ });
    open.focus();
    fireEvent.keyDown(open, { key: 'F10', shiftKey: true });
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  test('a row that can only be opened keeps the browser’s menu', () => {
    row();
    const open = screen.getByRole('button', { name: /^Fix the dock/ });
    expect(rightClick(open)).toBe(false);
    expect(fireEvent.keyDown(open, { key: 'ContextMenu' })).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('a Task shown as a work row, as on Home, says it opens a Task', () => {
    row({
      item: { ...chat, id: 'task-1', kind: 'task' },
      onSnoozeWake: vi.fn(),
    });
    rightClick(screen.getByRole('button', { name: /^Fix the dock/ }));
    expect(rows('Actions for Fix the dock')[0]).toBe('Open task');
  });

  test('a finger’s long-press on a hover row still opens nothing', () => {
    row({ onSnoozeWake: vi.fn() });
    const open = screen.getByRole('button', { name: /^Fix the dock/ });
    fireEvent.pointerDown(open, { pointerType: 'touch', button: 0 });
    expect(rightClick(open)).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

test('a Task row opens its ⋯ rows', () => {
  render(
    <InboxTaskRow
      item={{ ...chat, id: 'task-1', kind: 'task', title: 'Ship it' }}
      now={NOW}
      isSnoozed={false}
      onActivate={vi.fn()}
      onSnoozeWake={vi.fn()}
    />,
  );
  expect(
    rightClick(screen.getByRole('button', { name: /^Open task Ship it/ })),
  ).toBe(true);
  expect(rows('Actions for task Ship it')).toContain('Open task');
});

describe('an automation row', () => {
  const job: SchedulerJob = {
    name: 'digest',
    displayName: 'Morning digest',
    provider: 'built-in',
    prompt: 'x',
    enabled: true,
    schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' },
  } as SchedulerJob;
  const list = (
    props: Partial<React.ComponentProps<typeof ScheduleAutomationList>> = {},
  ) =>
    render(
      <ScheduleAutomationList
        jobs={[job]}
        agents={[]}
        projectName={() => undefined}
        onOpen={vi.fn()}
        isRunning={() => false}
        getMissedCount={() => 0}
        actions={{} as never}
        now={NOW}
        {...props}
      />,
    );

  test('a right-click anywhere on it opens its ⋯, not the automation', () => {
    const onOpen = vi.fn();
    list({ onOpen });
    expect(rightClick(screen.getByTestId('job-row-digest'))).toBe(true);
    expect(rows('Actions for Morning digest')).toEqual([
      'Open automation',
      'Run now',
      'Pause',
      'Edit',
      'Duplicate',
      'Delete',
    ]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test('a run in progress refuses Run now there too', () => {
    list({ isRunning: () => true });
    rightClick(screen.getByRole('link', { name: 'Morning digest' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Run now' }));
    expect(run.start).not.toHaveBeenCalled();
  });
});

describe('an agent row', () => {
  const list = (onCopy = vi.fn()) => {
    render(
      <PageFrame spec={{ title: 'Agents' }} routeIdentity="agents">
        <AgentsListPage agents={[]} onNew={vi.fn()} onCopy={onCopy} />
      </PageFrame>,
    );
    return onCopy;
  };

  test('collects its buttons', () => {
    const station = {
      slug: agentId('station'),
      name: 'Station Assistant',
      available: true,
    };
    agents.list = [station];
    const onCopy = list();
    rightClick(screen.getByRole('link', { name: 'Station Assistant' }));
    const listed = rows('Actions for Station Assistant');
    expect(listed[0]).toBe('Open agent');
    expect(listed.at(-1)).toBe('Copy to customize');
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Copy to customize' }),
    );
    expect(onCopy).toHaveBeenCalledWith(station);
    expect(navigate).not.toHaveBeenCalled();
  });

  describe('of your own', () => {
    const writer = { slug: agentId('writer'), name: 'Writer', available: true };
    const own = (
      agent: object = {},
      props: Partial<React.ComponentProps<typeof AgentsListPage>> = {},
    ) => {
      agents.list = [{ ...writer, ...agent }];
      const handlers = {
        onCopy: vi.fn(),
        onChat: vi.fn(),
        onDelete: vi.fn(async () => undefined),
        ...props,
      };
      render(
        <PageFrame spec={{ title: 'Agents' }} routeIdentity="agents">
          <AgentsListPage agents={[]} onNew={vi.fn()} {...handlers} />
        </PageFrame>,
      );
      rightClick(screen.getByRole('link', { name: 'Writer' }));
      return handlers;
    };
    const choose = (name: string) =>
      fireEvent.click(screen.getByRole('menuitem', { name }));

    test('offers Chat, Duplicate and Delete', () => {
      const { onChat, onCopy } = own();
      expect(rows('Actions for Writer')).toEqual([
        'Open agent',
        'Chat',
        'Duplicate',
        'Delete',
      ]);
      choose('Chat');
      expect(onChat).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'writer' }),
      );
      rightClick(screen.getByRole('link', { name: 'Writer' }));
      choose('Duplicate');
      expect(onCopy).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'writer' }),
      );
    });

    test('Delete asks first, and a refusal stays in the question', async () => {
      const onDelete = vi.fn(async () => {
        throw new Error('refused');
      });
      own({}, { onDelete });
      choose('Delete');
      const confirm = await screen.findByRole('alertdialog', {
        name: 'Delete agent',
      });
      expect(confirm.textContent).toContain('delete "Writer"');
      expect(onDelete).not.toHaveBeenCalled();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
      expect(await within(confirm).findByRole('alert')).toBeTruthy();
      expect(onDelete).toHaveBeenCalledTimes(1);
    });

    test('an agent that cannot run is not offered Chat', () => {
      own({ available: false, unavailableReason: 'Sign in first.' });
      expect(rows('Actions for Writer')).not.toContain('Chat');
    });

    test('a plugin’s agent is not deleted from here', () => {
      own({ plugin: 'acme' });
      expect(rows('Actions for Writer')).toEqual([
        'Open agent',
        'Chat',
        'Duplicate',
      ]);
    });

    test('an ACP agent is neither copied nor deleted', () => {
      own({ engineConnectionType: 'acp' });
      const menu = screen.queryByRole('menu');
      expect(menu?.textContent ?? '').not.toMatch(/Duplicate|Delete/);
    });
  });
});

test('an Inbox message opens its ⋯ on a right-click but not on a finger’s hold', () => {
  const dismiss = vi.fn();
  render(
    <NotificationHistoryRow
      items={[{ id: 'mute', label: 'Mute this agent', onSelect: dismiss }]}
      title="Build finished"
      label="Update"
      mark={{ tone: 'neutral', Glyph: () => null }}
      updatedAt={new Date(NOW).toISOString()}
      openAction={<a href="/chats">Open chat</a>}
    >
      <p>All checks passed</p>
    </NotificationHistoryRow>,
  );
  const body = screen.getByText('All checks passed');
  fireEvent.pointerDown(body, { pointerType: 'touch', button: 0 });
  expect(rightClick(body)).toBe(false);
  fireEvent.pointerUp(body, { pointerType: 'touch', button: 0 });
  expect(rightClick(body)).toBe(true);
  // What the message is for comes first.
  expect(rows('Message actions')).toEqual(['Open chat', 'Mute this agent']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Mute this agent' }));
  expect(dismiss).toHaveBeenCalledTimes(1);
});
