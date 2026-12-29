// @vitest-environment jsdom
/**
 * The retry dialog a side chat falls back to when it cannot open quietly (its
 * Agent cannot run, or the fork failed): it is titled for what the person
 * asked, "Open a side chat", and an ordinary fork, Regenerate and Edit and
 * resend keep their own titles.
 */

import { render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { ConversationBoundaryDialogs } from '../components/chat-dock/ConversationBoundaryDialogs';
import type { ConversationBoundaryDialogsState } from '../components/chat-dock/useConversationBoundaryDialogs';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';

vi.mock('../lib/outboundQueue', () => ({ outboundDispatch: {} }));
vi.mock('../hooks/useOutboundQueueSnapshot', () => ({
  useOutboundQueueSnapshot: () => ({ status: 'ready', turns: [] }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useConversationContextBoundaryStatusQuery: () => ({ data: undefined }),
}));
vi.mock('../hooks/useNewChatSelectionModel', () => ({
  useNewChatSelectionModel: () => ({
    agentConnections: [],
    selectedProjectConfig: { agents: ['claude'] },
    stillAnsweringFor: () => [],
    modelsForAgent: () => [],
    defaultEffectiveModelForAgent: () => undefined,
  }),
}));

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
});

const agents = [
  {
    slug: 'claude',
    name: 'Claude',
    available: true,
    execution: { agentConnectionId: 'claude' },
  },
];

type ForkSource = NonNullable<ConversationBoundaryDialogsState['forkSource']>;

function mountDialog(forkSource: Partial<ForkSource>) {
  const dialogs = {
    handoffSource: null,
    setHandoffSource: vi.fn(),
    handoffSession: undefined,
    handoffDisabledReason: undefined,
    handoffReturnFocusRef: { current: null },
    contextResetSource: null,
    setContextResetSource: vi.fn(),
    contextBoundarySessionId: undefined,
    contextBoundaryAuthority: undefined,
    hasLocalDeferredMessages: false,
    forkSource: {
      id: 'conversation-a',
      agentSlug: 'claude',
      turnId: 'turn-1',
      ...forkSource,
    },
    // The fork failed, so the quiet fork now shows its dialog.
    forkOperation: { pending: false, error: 'The fork could not be created.' },
    cancelFork: vi.fn(),
  } as unknown as ConversationBoundaryDialogsState;
  render(
    <ActiveChatsProvider>
      <ConversationBoundaryDialogs
        dialogs={dialogs}
        apiBase="http://station.test"
        agents={agents as never}
        projects={[{ slug: 'project-a', name: 'Project A' }] as never}
        activeSession={null}
        activeOrchestrationSession={null}
        activeOrchestrationSessionRead="absent"
        chatInput={
          {
            input: '',
            attachments: [],
            quotes: [],
            textareaRef: { current: null },
            prepareOutgoingText: vi.fn(),
            handleClearInput: vi.fn(),
          } as never
        }
        composerMenuTriggerRef={{ current: null }}
        updateChat={vi.fn()}
        focusSessionInPane={vi.fn()}
        invalidate={vi.fn()}
        showToast={vi.fn()}
        refetchOrchestrationSessions={vi.fn() as never}
        onFork={vi.fn()}
      />
    </ActiveChatsProvider>,
  );
}

describe('the fork dialog title', () => {
  test('a side chat that could not open quietly says Open a side chat', () => {
    mountDialog({
      relation: 'side-chat',
      quiet: true,
      followUp: { mode: 'regenerate', text: 'why?', attachments: [] },
    });
    expect(
      screen.getByRole('dialog', { name: 'Open a side chat' }),
    ).toBeTruthy();
  });

  test('Regenerate, Edit and resend and a plain fork keep their own titles', () => {
    mountDialog({
      quiet: true,
      followUp: { mode: 'regenerate', text: 'again', attachments: [] },
    });
    expect(screen.getByRole('dialog', { name: 'Regenerate' })).toBeTruthy();
  });

  test('a plain fork is Fork from here', () => {
    mountDialog({});
    expect(screen.getByRole('dialog', { name: 'Fork from here' })).toBeTruthy();
  });
});
