// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import {
  ChatTurnPatchContext,
  type ChatTurnPatchTarget,
} from '../../chat/ChatTurnPatchContext';
import { TurnChanges } from '../../chat/TurnChanges';
import {
  ChatInspectorPanel,
  type ChatInspectorTab,
} from '../ChatCodingInspectorPanel';

vi.mock('../../chat/CheckpointRestoreButton', () => ({
  CheckpointRestoreButton: () => null,
}));
vi.mock('../DiffPanel', async (original) => ({
  ...(await original<typeof import('../DiffPanel')>()),
  DiffPanel: () => <p>Working tree</p>,
  ObservedDiffPanel: ({ diff }: { diff: string }) => <pre>{diff}</pre>,
}));
vi.mock('@kontourai/station-sdk/client/checkpoint-restore', () => ({
  readCheckpointTurnDiff: async (
    _apiBase: string,
    session: string,
    turn: string,
  ) =>
    new Map([
      ['old:first', '+First patch'],
      ['current:second', '+Second patch'],
    ]).get(`${session}:${turn}`),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://station.example' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.example',
    authorityKey: 'owner',
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'parallel-worktree', enabled: true }],
  }),
}));

function Panel({
  chatWorkspace,
  initialTab,
  inProject,
  changes,
}: {
  chatWorkspace: boolean;
  initialTab: ChatInspectorTab;
  inProject: boolean;
  changes: string[];
}) {
  const [tab, setTab] = useState<ChatInspectorTab>(initialTab);
  const [patch, setPatch] = useState<ChatTurnPatchTarget>();
  return (
    <ChatTurnPatchContext.Provider
      value={(target) => {
        setPatch(target);
        setTab('changes');
      }}
    >
      <article aria-label="First answer">
        <TurnChanges sessionId="old" turnId="first" hasChanges />
      </article>
      <article aria-label="Second answer">
        <TurnChanges sessionId="current" turnId="second" hasChanges />
      </article>
      <ChatInspectorPanel
        chatWorkspace={chatWorkspace}
        patch={patch}
        id="chat"
        inline
        anchorRef={{ current: null }}
        onClose={() => {}}
        tab={tab}
        onSelect={setTab}
        onClearPatch={() => {}}
        project={
          inProject ? { slug: 'station', workingDir: '/repo/station' } : null
        }
        data={{ title: 'Release prep' }}
        details={{
          workspace: { projectName: 'Station', directory: '/repo/station' },
          gitStatus: {
            isRepo: true,
            branch: 'release',
            changes,
            staged: 0,
            unstaged: changes.length,
            untracked: 0,
            lastCommit: null,
            ahead: 0,
            behind: 0,
          },
          status: null,
          backgroundTasksRunning: 0,
          pendingMessages: 0,
          conversationId: 'conv',
          details: { redesigned: chatWorkspace, approvals: 'Ask first' },
        }}
      />
    </ChatTurnPatchContext.Provider>
  );
}

function mount(
  chatWorkspace = true,
  initialTab: ChatInspectorTab = 'details',
  inProject = false,
  changes = ['a.ts', 'b.ts'],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NavigationProvider>
        <Panel
          chatWorkspace={chatWorkspace}
          initialTab={initialTab}
          inProject={inProject}
          changes={changes}
        />
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

const tabNames = () =>
  within(screen.getByRole('tablist', { name: 'Chat inspector' }))
    .getAllByRole('tab')
    .map((tab) => tab.textContent?.trim());

test('with Chat workspace the Usage route opens Details, which holds Usage, beside Files, Changes and Terminal', () => {
  mount(true, 'usage');
  expect(tabNames()).toEqual(['Details', 'Files', 'Changes 2', 'Terminal']);
  expect(
    screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected'),
  ).toBe('true');
  expect(screen.getByText('Release prep', { selector: 'strong' })).toBeTruthy();
  for (const tab of [/^Changes/, 'Files', 'Terminal']) {
    fireEvent.click(screen.getByRole('tab', { name: tab }));
    const panel = within(screen.getByRole('tabpanel', { name: tab }));
    expect(panel.getByText('This chat has no project folder')).toBeTruthy();
  }
});

test('without Chat workspace the inspector keeps its own Usage tab and no counts', () => {
  mount(false);
  expect(tabNames()).toEqual([
    'Details',
    'Usage',
    'Changes',
    'Files',
    'Terminal',
  ]);
  expect(screen.getByText('This chat', { selector: 'strong' })).toBeTruthy();
});

test('a transcript link opens the selected turn patch in the Changes tab', async () => {
  mount();
  for (const [answer, patch] of [
    ['First answer', '+First patch'],
    ['Second answer', '+Second patch'],
  ]) {
    fireEvent.click(
      within(screen.getByRole('article', { name: answer })).getByRole(
        'button',
        { name: 'Open turn patch' },
      ),
    );
    const changes = within(screen.getByRole('tabpanel', { name: /^Changes/ }));
    expect(await changes.findByText(patch)).toBeTruthy();
  }
});

test('the Changes tab has no count when the checkout is clean', () => {
  mount(true, 'details', true, []);
  const tabs = within(screen.getByRole('tablist', { name: 'Chat inspector' }));
  expect(tabs.getByRole('tab', { name: /^Changes$/ })).toBeTruthy();
});
