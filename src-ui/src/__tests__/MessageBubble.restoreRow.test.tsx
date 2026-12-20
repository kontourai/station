/** @vitest-environment jsdom */

/**
 * The message menu's Restore files row is drawn only for a person who may
 * continue the chat and, for a chat on another Station, only while that
 * Station is current and allows checkpoint restore (lane N, N-SQ3 item 1).
 * The user message's menu is the one every chat kind draws; a relay answer
 * has no host answer actions.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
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
vi.mock('@kontourai/station-sdk/client/checkpoint-restore', () => ({
  previewCheckpointRestore: vi.fn(),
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

async function restoreRowFor({
  canContinue = true,
  station,
}: {
  canContinue?: boolean;
  station?: StationConnection;
}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatDetailsIntentContext.Provider value={vi.fn()}>
        <ConversationConnectionProvider
          value={{
            apiBase: station?.targetApiBase ?? 'http://station.test',
            ...(station ? { station, requestScope: station.requestScope } : {}),
          }}
        >
          <MessageBubble
            msg={message}
            idx={0}
            followingAnswerCheckpoint
            activeSession={{
              id: 'session-1',
              agentSlug: 'station',
              messageCount: 1,
              callerAccess: { continue: canContinue, startChat: canContinue },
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
  fireEvent.click(
    await screen.findByRole('button', { name: 'More message actions' }),
  );
  expect(
    await screen.findByRole('menuitem', { name: 'Copy text' }),
  ).toBeTruthy();
  return screen.queryByRole('menuitem', { name: 'Restore files to here…' });
}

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
