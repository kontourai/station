/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import {
  buildActiveChatTaskItems,
  buildHomeWorkItems,
  withProjectNames,
} from '../views/home/home-view-model';

/**
 * A project row reads the project's name, not its slug. A chat that stored no
 * name falls back to the slug in the view model (it has nothing else), and the
 * hooks that hold the project list put the name back, the way the compact dock
 * row already looks it up.
 */
const names = new Map([['fixture-project', 'Fixture Project']]);

function slugOnlyChat() {
  return buildActiveChatTaskItems({
    chats: {
      one: {
        conversationId: 'conversation-1',
        agentSlug: 'codex',
        agentName: 'Codex',
        title: 'Plan the release',
        projectSlug: 'fixture-project',
        createdAt: 10,
        messages: [{ timestamp: '2026-08-24T12:00:00Z' }],
      },
    } as any,
    agents: [] as any,
  });
}

describe('withProjectNames', () => {
  test('a row whose label is only its slug reads the project name', () => {
    const [row] = slugOnlyChat();
    expect(row.projectLabel).toBe('fixture-project');
    expect(withProjectNames([row], names)[0].projectLabel).toBe(
      'Fixture Project',
    );
  });

  test('a stored name, an unknown slug and a row with no project are left alone', () => {
    const [row] = slugOnlyChat();
    const stored = { ...row, projectLabel: 'Kept name' };
    const unknown = { ...row, projectSlug: 'other', projectLabel: 'other' };
    const none = {
      ...row,
      projectSlug: undefined,
      projectLabel: 'No project',
    };
    const out = withProjectNames([stored, unknown, none], names);
    expect(out.map((item) => item.projectLabel)).toEqual([
      'Kept name',
      'other',
      'No project',
    ]);
  });

  test('a remote row that shares a local slug never takes the local name', () => {
    const session = (threadId: string) => ({
      threadId,
      provider: 'codex',
      status: 'ready',
      lifecycleState: 'running',
      hasActiveTurn: true,
      createdAt: '2026-07-28T13:00:00Z',
      updatedAt: '2026-07-28T13:00:00Z',
      isLoaded: true,
      isPersisted: true,
      answerability: { answerable: true },
      eventCount: 1,
      projectSlug: 'fixture-project',
    });
    const items = buildHomeWorkItems({
      chats: {},
      sessions: [session('local-thread')] as any,
      agents: [] as any,
      remoteEnvironments: [
        {
          environmentId: 'remote',
          environmentName: 'Remote',
          sessions: [session('remote-thread')] as any,
        },
      ],
    });
    const local = items.find((item) => !item.environmentId);
    const remote = items.find((item) => item.environmentId === 'remote');
    expect(local?.projectSlug).toBe('fixture-project');
    expect(remote?.projectSlug).toBe('fixture-project');
    const named = withProjectNames(items, names);
    expect(named.find((item) => !item.environmentId)?.projectLabel).toBe(
      'Fixture Project',
    );
    expect(
      named.find((item) => item.environmentId === 'remote')?.projectLabel,
    ).toBe('fixture-project');
  });

  test('a task delegated to a paired Station keeps the label it came with', () => {
    const [row] = slugOnlyChat();
    const delegated = {
      ...row,
      delegationEnvironmentKind: 'peer' as const,
    };
    expect(withProjectNames([delegated], names)[0].projectLabel).toBe(
      'fixture-project',
    );
  });

  test('with no project list it returns the same items', () => {
    const items = slugOnlyChat();
    expect(withProjectNames(items, new Map())).toBe(items);
  });
});

describe('useInboxWorkItems', () => {
  test('the inbox rows carry the project name, not the slug', async () => {
    vi.resetModules();
    const [row] = slugOnlyChat();
    vi.doMock('../contexts/open-chats-store', () => ({
      useOpenChatInbox: () => ({
        items: [row],
        currentSessionIdByConversation: new Map(),
      }),
    }));
    vi.doMock('../hooks/useProjectNames', () => ({
      useProjectNames: () => names,
    }));
    const { useInboxWorkItems } = await import(
      '../views/home/useInboxWorkItems'
    );
    const { result } = renderHook(() => useInboxWorkItems([] as any, []));
    expect(result.current.map((item) => item.projectLabel)).toContain(
      'Fixture Project',
    );
    expect(result.current.map((item) => item.projectLabel)).not.toContain(
      'fixture-project',
    );
    vi.doUnmock('../contexts/open-chats-store');
    vi.doUnmock('../hooks/useProjectNames');
  });
});
