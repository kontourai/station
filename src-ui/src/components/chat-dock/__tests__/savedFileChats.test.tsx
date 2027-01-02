/** @vitest-environment jsdom */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationListItem } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import { workStatus } from '../../../views/home/work-status';

const sdk = vi.hoisted(() => ({
  inventory: vi.fn(),
  remove: vi.fn(),
  messages: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useConversationInventoryQuery: sdk.inventory,
  useDeleteConversationMutation: () => ({
    mutateAsync: sdk.remove,
    isPending: false,
    isError: false,
  }),
  fetchConversationMessages: sdk.messages,
}));
vi.mock('../../../hooks/useProjectNames', () => ({
  useProjectNames: () => new Map([['atlas', 'Atlas']]),
}));

const { default: ChatRowDialogs } = await import('../ChatRowDialogs');
const { savedFileChatOf } = await import('../savedFileChats');
const { useSavedFileChats } = await import('../useSavedFileChats');

const chat = (
  id: string,
  extra: Partial<ConversationListItem> = {},
): ConversationListItem => ({
  id,
  source: 'store',
  agentSlug: agentId('writer'),
  title: `${id} title`,
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-10-02T09:00:00.000Z',
  messageCount: 2,
  mutable: true,
  answerability: { answerable: true },
  ...extra,
});

function list(chats: ConversationListItem[], items: HomeWorkItem[] = []) {
  sdk.inventory.mockReturnValue({
    data: chats,
    hasMore: false,
    loadMore: vi.fn(),
  });
  let result!: ReturnType<typeof useSavedFileChats>;
  const agents = [{ slug: 'writer', name: 'Writer' }];
  function Probe() {
    result = useSavedFileChats(items, true, agents);
    return null;
  }
  render(<Probe />);
  return result.items;
}

beforeEach(() => {
  sdk.remove.mockReset();
  sdk.messages.mockReset();
});

describe('chats kept as files', () => {
  test('are finished rows by their own date, never unread and never waiting', () => {
    const [row] = list([chat('old', { projectSlug: 'atlas' })]);
    expect(row).toMatchObject({
      title: 'old title',
      agentLabel: 'Writer',
      projectLabel: 'Atlas',
      updatedAt: Date.parse('2026-10-02T09:00:00.000Z'),
    });
    expect(row?.unread).toBeUndefined();
    expect(row?.readStateUnavailable).toBeUndefined();
    expect(workStatus(row!, Date.now(), undefined).lane).toBe('finished');
  });

  test('a chat that also has a Session is that row, not a second one', () => {
    const session = {
      id: 'row',
      kind: 'orchestration',
      conversationId: 'both',
    } as HomeWorkItem;
    expect(
      list([chat('both'), chat('alone')], [session]).map(({ id }) => id),
    ).toEqual(['row', expect.stringContaining('alone')]);
  });

  test('a tab that never learned its chat’s name takes the one Station knows', () => {
    const tab = (id: string, title: string) =>
      ({
        id,
        kind: 'chat',
        conversationId: id,
        title,
        agentLabel: 'Writer',
      }) as HomeWorkItem;
    const rows = list(
      [chat('unnamed'), chat('opened'), chat('named')],
      [
        tab('unnamed', 'Writer Chat'),
        tab('opened', 'New chat'),
        tab('named', 'My own name'),
        tab('begun', 'New chat'),
      ],
    );
    expect(rows.map(({ title }) => title)).toEqual([
      'unnamed title',
      'opened title',
      'My own name',
      // Nobody knows another name for it yet.
      'New chat',
    ]);
  });

  test('a fork nobody has written in yet is told apart: it can go on', () => {
    const [file, fork] = list([
      chat('file'),
      chat('fork', {
        forkProvenance: { forkedFrom: {} as never, forkedTo: [] },
      }),
    ]);
    expect(savedFileChatOf(file!)).toEqual({
      agentSlug: 'writer',
      conversationId: 'file',
      isFork: false,
    });
    expect(savedFileChatOf(fork!)?.isFork).toBe(true);
    expect(savedFileChatOf({ id: 'a-session' })).toBeUndefined();
  });
});

describe('what a row asks for', () => {
  const wrap = (node: ReactNode) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        {node}
      </QueryClientProvider>,
    );
  const file = {
    agentSlug: 'writer',
    conversationId: 'old',
    title: 'Hosting offers',
  };
  const trigger = document.body;

  test('reading says the chat cannot go on, and shows its words', async () => {
    sdk.messages.mockResolvedValue([
      { role: 'user', content: 'Compare two offers' },
      { role: 'assistant', content: 'The first is cheaper.' },
    ]);
    wrap(
      <ChatRowDialogs
        dialog={{ kind: 'read', trigger, ...file }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/but not continue it/)).toBeTruthy();
    expect(await screen.findByText('The first is cheaper.')).toBeTruthy();
    expect(sdk.messages).toHaveBeenCalledWith('writer', 'old');
  });

  test('deleting asks first, by the chat’s name', () => {
    wrap(
      <ChatRowDialogs
        dialog={{
          kind: 'delete',
          trigger,
          chat: { kind: 'file', rowId: 'row', ...file },
        }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'Hosting offers',
    );
    expect(sdk.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
    expect(sdk.remove).toHaveBeenCalledOnce();
  });
});
