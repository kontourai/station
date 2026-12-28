/** @vitest-environment jsdom */

/**
 * The message menu's Restore files row is drawn only for a person who may
 * continue the chat and, for a chat on another Station, only while that
 * Station is current and allows checkpoint restore (lane N, N-SQ3 item 1).
 * The user message's menu is the one every chat kind draws; a relay answer
 * has no host answer actions. In the Chat workspace, a reader that cannot
 * open Details keeps the classic Fork icon where the dock's chat offers Edit
 * and resend.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../app-shell/chat-workspace-preview';
import { ChatDetailsIntentContext } from '../components/chat-dock/chatDetailsIntent';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';
import {
  conversationCapabilitiesFromAuthority,
  type StationConnection,
} from '../connections/station-connection';
import type { ChatMessage } from '../types';

vi.mock('react-markdown', () => ({
  default: ({ children }: { children?: string }) => <div>{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: () => null }));
vi.mock('../components/chat/message-bubble/MessageRating', () => ({
  MessageRating: () => null,
}));
vi.mock('../components/icons/UserIcon', () => ({ UserIcon: () => null }));
vi.mock('../components/chat/AttachAnswerToTaskButton', () => ({
  ConnectedAnswerActions: () => null,
  ConnectedAttachAnswerToTaskButton: () => null,
  ConnectedAttachUserInputToTaskButton: () => null,
}));
vi.mock('../components/chat/ConnectedAnswerBasisAffordance', () => ({
  ConnectedAnswerBasisAffordance: () => null,
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useSessionRelationsQuery: () => ({ data: { links: [] } }),
}));
const restore = vi.hoisted(() => ({ preview: vi.fn() }));
vi.mock('@kontourai/station-sdk/client/checkpoint-restore', () => ({
  previewCheckpointRestore: restore.preview,
  confirmCheckpointRestore: vi.fn(),
}));
vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../contexts/ApiBaseContext')>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'host',
    isCurrent: () => true,
  }),
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const { MessageBubble } = await import('../components/chat/MessageBubble');

afterEach(cleanup);

const message: ChatMessage = {
  role: 'user',
  content: 'Change two files',
  sessionId: 'session-1',
  turnId: 'turn-1',
  sourceEventId: 'event-1',
};

function remote({
  current = true,
  mutationAllowed = true,
}: {
  current?: boolean;
  mutationAllowed?: boolean;
}): StationConnection {
  const requestScope = {
    apiBase: 'https://build.example.test',
    authorityKey: 'build',
    isCurrent: () => current,
  };
  return {
    routeKind: 'relay',
    environmentId: 'build',
    stationName: 'Build Box',
    stationKey: 'build',
    targetApiBase: requestScope.apiBase,
    requestScope,
    authorityNamespace: 'viewer',
    runtimeKey: 'build-runtime',
    binding: {
      version: 1,
      environmentId: 'build',
      stationName: 'Build Box',
      affinity: {
        kind: 'peer',
        sourceEnvironmentId: 'local',
        sourceConnectionId: 'local',
        principalNamespace: 'viewer',
      },
    },
    capabilities: conversationCapabilitiesFromAuthority(
      {
        schemaVersion: 'station.authority-observation/v1',
        environmentId: 'build',
        principal: { kind: 'human', id: 'human:local:operator' },
        grant: { kind: 'operator' },
      },
      { remote: true, mutationAllowed },
    ),
    isCurrent: () => current,
  };
}

/** A chat reached through another Station's relay: restore needs a direct one. */
function relayOnly(): StationConnection {
  const station = remote({});
  return {
    ...station,
    capabilities: {
      ...station.capabilities,
      checkpointRestore: {
        state: 'denied',
        reason: 'direct-connection-required',
      },
    },
  };
}

async function restoreRowFor({
  canContinue = true,
  canMutate = true,
  station,
  msg = message,
}: {
  canContinue?: boolean;
  canMutate?: boolean;
  station?: StationConnection;
  msg?: ChatMessage;
}) {
  const menuName = 'More message actions';
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatDetailsIntentContext.Provider value={vi.fn()}>
        <ConversationConnectionProvider
          value={{
            apiBase: station?.targetApiBase ?? 'http://station.test',
            ...(station ? { station } : {}),
          }}
        >
          <MessageBubble
            msg={msg}
            idx={0}
            followingAnswerCheckpoint
            activeSession={{
              id: 'session-1',
              agentSlug: 'station',
              messageCount: 1,
              callerAccess: { continue: canContinue, startChat: canContinue },
              canMutate,
            }}
            agents={[]}
            chatFontSize={14}
            showReasoning={false}
            onCopy={() => {}}
          />
        </ConversationConnectionProvider>
      </ChatDetailsIntentContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: menuName }));
  // The menu opened with its other rows: never an empty menu.
  expect(
    await screen.findByRole('menuitem', { name: 'Copy text' }),
  ).toBeTruthy();
  return screen.queryByRole('menuitem', { name: 'Restore files to here…' });
}

// Main's CheckpointRestoreButton draws nothing for a chat on another Station
// (`direct-connection-required`). The bubble decides once, from the Station's
// capability, whether there is a restore point, and hands the same one to the
// message menu and the answer menu, so neither draws or counts an empty row.
test('a chat here offers Restore files; one on another Station has no row', async () => {
  expect(await restoreRowFor({})).toBeTruthy();
  cleanup();
  expect(await restoreRowFor({ station: relayOnly() })).toBeNull();
  const menu = screen.getByRole('menu');
  expect(
    [...menu.querySelectorAll('[role="menuitem"]')].every(
      (row) => (row.textContent ?? '').trim().length > 0,
    ),
  ).toBe(true);
});

test.each([
  ['with a restore point', true],
  ['without one (a chat on another Station)', false],
])('the answer menu %s draws exactly its rows', async (_label, restore) => {
  const { default: TurnActionsMenu } = await import(
    '../components/chat/TurnActionsMenu'
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TurnActionsMenu
        redesigned
        onCopyText={() => {}}
        {...(restore
          ? { restorePoint: { sessionId: 'session-1', turnId: 'turn-1' } }
          : {})}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'More answer actions' }));
  const rows = screen
    .getAllByRole('menuitem')
    .map((row) => (row.textContent ?? '').trim());
  expect(rows.every((row) => row.length > 0)).toBe(true);
  expect(rows.includes('Restore files to here…')).toBe(restore);
  expect(rows).toContain('Copy text');
});

test('a person who may continue the chat gets the Restore files row', async () => {
  expect(await restoreRowFor({})).toBeTruthy();
});

test('a current remote Station that allows restore keeps the row', async () => {
  expect(await restoreRowFor({ station: remote({}) })).toBeTruthy();
});

test('no Restore files row for a reader who cannot continue the chat', async () => {
  expect(await restoreRowFor({ canContinue: false })).toBeNull();
});

test('no Restore files row while the remote Station is not current', async () => {
  expect(
    await restoreRowFor({ station: remote({ current: false }) }),
  ).toBeNull();
});

test('no Restore files row when the remote Station does not allow restore', async () => {
  expect(
    await restoreRowFor({ station: remote({ mutationAllowed: false }) }),
  ).toBeNull();
});

test('no Restore files row on a chat this window cannot change, even for a person who may continue it', async () => {
  // A read-only or still-resolving open read: `conversationCanMutate` is
  // false while the caller's own access still says continue.
  expect(await restoreRowFor({ canMutate: false })).toBeNull();
});

test('the Restore dialog lists the preview’s paths; the answer’s own changed files are ignored', async () => {
  restore.preview.mockResolvedValueOnce({
    previewId: 'preview-1',
    threadId: 'session-1',
    turnId: 'turn-1',
    phase: 'settle',
    checkpointId: 'checkpoint-1',
    repoRoot: '/repo',
    targetTreeSha: 'a'.repeat(40),
    currentTreeSha: 'b'.repeat(40),
    paths: [{ status: 'M', path: 'src/restored.ts' }],
    pathsTruncated: false,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const row = await restoreRowFor({
    // The turn's own changed-files record, which the restore must not list.
    msg: {
      ...message,
      changedFiles: {
        status: 'available',
        files: [
          { path: 'src/per-turn-only.ts', status: 'modified' },
          { path: 'docs/per-turn-only.md', status: 'added' },
        ],
      },
    } as ChatMessage,
  });
  expect(row).toBeTruthy();
  fireEvent.click(row!);
  const dialog = await screen.findByRole('alertdialog');
  expect(restore.preview).toHaveBeenCalledOnce();
  expect(dialog.textContent).toContain('src/restored.ts');
  expect(dialog.textContent).not.toContain('per-turn-only');
});

test.each([false, true])(
  'in the Chat workspace, where Details opens from the chat (%s), the message’s hover bar keeps two buttons at most',
  async (details) => {
    const bubble = (
      <MessageBubble
        msg={{ ...message, answerEligible: true }}
        idx={0}
        activeSession={{
          id: 'session-1',
          agentSlug: 'station',
          messageCount: 1,
          callerAccess: { continue: true, startChat: true },
          canMutate: true,
        }}
        agents={[]}
        chatFontSize={14}
        showReasoning={false}
        onCopy={() => {}}
        onForkFromTurn={vi.fn()}
        resendSource={{ fork: null, text: message.content, parts: [] }}
        onResendFromMessage={vi.fn()}
      />
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatWorkspacePreviewContext.Provider
          value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true }}
        >
          <ConversationConnectionProvider
            value={{ apiBase: 'http://station.test' }}
          >
            {details ? (
              <ChatDetailsIntentContext.Provider value={vi.fn()}>
                {bubble}
              </ChatDetailsIntentContext.Provider>
            ) : (
              bubble
            )}
          </ConversationConnectionProvider>
        </ChatWorkspacePreviewContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByRole('button', { name: /^Copy/ });
    const bar = document.querySelector<HTMLElement>('.message-action-bar')!;
    // Edit and resend is a row of the ⋯ either way, never a third icon.
    expect(
      within(bar).queryByRole('button', { name: 'Edit and resend' }),
    ).toBeNull();
    // Without Details the classic fork icon stays (main's bar); with it,
    // Fork moves into the ⋯ too.
    expect(
      Boolean(
        within(bar).queryByRole('button', { name: 'Fork from this answer' }),
      ),
    ).toBe(!details);
    expect(within(bar).getAllByRole('button').length).toBeLessThanOrEqual(
      details ? 2 : 3,
    );
  },
);
