/** @vitest-environment jsdom */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { AUTOMATION_CHAT_HELD_REASON } from '@kontourai/station-contracts/automation';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { conversationConnection } from '../components/conversation/__tests__/fixtures';
import {
  AutomationChatHeldContext,
  ConversationConnectionProvider,
} from '../components/conversation/ConversationConnectionContext';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { ChatMessage } from '../types';

vi.mock('react-markdown', () => ({
  default: ({ children }: { children?: string }) => <div>{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: () => null }));
vi.mock('../components/icons/UserIcon', () => ({ UserIcon: () => null }));
vi.mock('../components/chat/AttachAnswerToTaskButton', () => ({
  ConnectedAnswerActions: ({
    sessionId,
    turnId,
  }: {
    sessionId: string;
    turnId: string;
  }) => (
    <>
      <output data-testid="answer-origin">{`${sessionId}/${turnId}`}</output>
      <output data-testid="basis-origin">{`${sessionId}/${turnId}`}</output>
    </>
  ),
  ConnectedAttachAnswerToTaskButton: ({
    sessionId,
    turnId,
  }: {
    sessionId: string;
    turnId: string;
  }) => <output data-testid="answer-origin">{`${sessionId}/${turnId}`}</output>,
  ConnectedAttachUserInputToTaskButton: ({
    sessionId,
    eventId,
  }: {
    sessionId: string;
    eventId: string;
  }) => <output data-testid="input-origin">{`${sessionId}/${eventId}`}</output>,
}));
vi.mock('../components/chat/ConnectedAnswerBasisAffordance', () => ({
  ConnectedAnswerBasisAffordance: ({
    sessionId,
    turnId,
  }: {
    sessionId: string;
    turnId: string;
  }) => <output data-testid="basis-origin">{`${sessionId}/${turnId}`}</output>,
}));

const readRatings = vi.hoisted(() => vi.fn(() => ({ data: [] })));
const createProposalTask = vi.hoisted(() => vi.fn());
const proposalControls = vi.hoisted(() => ({
  unavailable: false,
  pending: false,
}));
const proposalCardProps = vi.hoisted(
  () => [] as Array<{ conversationId?: string; sessionId: string }>,
);
vi.mock('../components/chat/TaskProposalCard', async (original) => {
  const actual =
    await original<typeof import('../components/chat/TaskProposalCard')>();
  return {
    ...actual,
    TaskProposalCard: (
      props: Parameters<typeof actual.TaskProposalCard>[0],
    ) => {
      if (proposalControls.pending) throw new Promise(() => {});
      if (proposalControls.unavailable) throw new Error('Controls unavailable');
      proposalCardProps.push(props);
      return actual.TaskProposalCard(props);
    },
  };
});
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useQueryClient: () => ({
    invalidateQueries: vi.fn().mockResolvedValue(undefined),
  }),
  useFeedbackRatingsQuery: readRatings,
  useSaveFeedbackRatingMutation: () => ({ mutateAsync: vi.fn() }),
  useDeleteFeedbackRatingMutation: () => ({ mutateAsync: vi.fn() }),
  useSessionRelationsQuery: () => ({ data: { links: [] } }),
  useCreateTaskMutation: () => ({
    mutateAsync: createProposalTask,
    isPending: false,
  }),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ slug: 'alpha', name: 'Alpha' }] }),
}));

const voice = vi.hoisted(() => ({
  stationVoice: false,
  activeTTS: {
    isSupported: true,
    speaking: false,
    speak: vi.fn(),
  },
}));
vi.mock('../contexts/VoiceProviderContext', () => ({
  useOptionalVoiceProviderContext: () => voice,
  useVoiceProviderContext: () => voice,
}));

const { MessageBubble } = await import('../components/chat/MessageBubble');

function row(
  message: ChatMessage,
  conversationId?: string,
  followUpEnabled = false,
) {
  return (
    <MessageBubble
      msg={message}
      idx={0}
      activeSession={{
        id: 'replacement-session',
        followUpEnabled,
        ...(conversationId ? { conversationId } : {}),
        agentSlug: 'station',
        projectSlug: 'alpha',
        messageCount: 1,
      }}
      agents={[]}
      chatFontSize={14}
      showReasoning={false}
      onCopy={() => {}}
    />
  );
}

describe('MessageBubble answer Session identity', () => {
  async function openFollowUpAnswer() {
    render(
      row(
        {
          role: 'assistant',
          id: 'answer-1',
          content: 'Review the release notes.',
          sessionId: 'original-session',
          turnId: 'turn-1',
          answerEligible: true,
        },
        'conversation-1',
        true,
      ),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'More answer actions' }),
    );
    expect(
      screen.getByRole('menuitem', { name: 'Keep follow-up…' }),
    ).toBeTruthy();
  }

  test('offers follow-up without playback when Station Voice is off', async () => {
    await openFollowUpAnswer();
    expect(screen.queryByRole('menuitem', { name: 'Read aloud' })).toBeNull();
  });

  test('reads the selected historical answer only on request alongside follow-up', async () => {
    voice.stationVoice = true;
    onTestFinished(() => {
      voice.stationVoice = false;
      voice.activeTTS.speak.mockClear();
    });
    await openFollowUpAnswer();
    expect(voice.activeTTS.speak).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Read aloud' }));
    expect(voice.activeTTS.speak).toHaveBeenCalledExactlyOnceWith(
      'Review the release notes.',
      undefined,
    );
    expect(screen.queryByRole('menu', { name: 'Answer actions' })).toBeNull();
  });

  test('attaches a historical row using its originating execution Session', async () => {
    render(
      row(
        {
          role: 'assistant',
          content: 'Historical answer',
          sessionId: 'original-session',
          turnId: 'turn-1',
          answerEligible: true,
        },
        'conversation-1',
      ),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'More answer actions' }),
    );
    expect((await screen.findByTestId('answer-origin')).textContent).toBe(
      'original-session/turn-1',
    );
    expect(screen.queryByTestId('basis-origin')).toBeNull();
  });

  const untagged: ChatMessage = {
    role: 'assistant',
    content: 'Unknown origin',
    turnId: 'turn-1',
    answerEligible: true,
  };

  test('does not guess the active replacement Session for an untagged historical row', async () => {
    // The overflow is a lazy chunk: preload it and let it settle, or its
    // absence below would hold before it could have rendered.
    await import('../components/chat/TurnActionsMenu');
    render(row(untagged, 'conversation-1'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(
      screen.queryByRole('button', { name: 'More answer actions' }),
    ).toBeNull();
    expect(screen.queryByTestId('answer-origin')).toBeNull();
    expect(screen.queryByTestId('basis-origin')).toBeNull();
  });

  // The control for the refusal above: without a conversation there is no
  // replacement Session, so the active Session is the row's own.
  test('attaches an untagged legacy one-session row to the active Session', async () => {
    render(row(untagged));
    fireEvent.click(
      await screen.findByRole('button', { name: 'More answer actions' }),
    );
    expect((await screen.findByTestId('answer-origin')).textContent).toBe(
      'replacement-session/turn-1',
    );
  });

  test('offers a Task action only for a durable user row with its full source tuple', async () => {
    render(
      row(
        {
          role: 'user',
          content: 'Durable input',
          sessionId: 'original-session',
          turnId: 'turn-1',
          sourceEventId: 'event-1',
        },
        'conversation-1',
      ),
    );
    // Desktop: the pin is a row of the bubble's ⋯ menu, not a standing button.
    expect(screen.queryByTestId('input-origin')).toBeNull();
    fireEvent.click(
      await screen.findByRole('button', { name: 'More message actions' }),
    );
    expect((await screen.findByTestId('input-origin')).textContent).toBe(
      'original-session/event-1',
    );
  });

  test('does not offer a Task action for an optimistic or content-reconciled user row', () => {
    render(
      row({ role: 'user', content: 'Optimistic input', clientId: 'local-1' }),
    );
    expect(screen.queryByTestId('input-origin')).toBeNull();
  });
});

const proposalText =
  '```station-task-proposal\n' +
  JSON.stringify({
    title: 'Installer progress',
    goal: 'See the current step.',
    doneWhen: ['Steps have counts.'],
    firstStep: 'Find the installer.',
  }) +
  '\n```';

test('the chat keeps the compact answer while proposal controls load', () => {
  const key = 'station-task-proposals-accepted';
  const source = JSON.stringify([
    'station-one',
    'original-session',
    'shape-turn',
  ]);
  localStorage.setItem(key, JSON.stringify([[source, 'accepted-task']]));
  proposalControls.pending = true;
  onTestFinished(() => {
    proposalControls.pending = false;
    localStorage.removeItem(key);
  });
  render(
    <AuthorityPersistenceContext.Provider
      value={{
        status: 'verified',
        namespace: 'station-one',
        observation: null,
      }}
    >
      {row({
        role: 'assistant',
        content: proposalText,
        sessionId: 'original-session',
        turnId: 'shape-turn',
        answerEligible: true,
      })}
    </AuthorityPersistenceContext.Provider>,
  );
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Open Task' })
      .disabled,
  ).toBe(true);
  expect(screen.queryByText('Steps have counts.')).toBeNull();
});

test('a hold on the current chat makes its existing proposal read only until release', async () => {
  const proposal = (held: boolean) => (
    <AutomationChatHeldContext.Provider
      value={held ? AUTOMATION_CHAT_HELD_REASON : undefined}
    >
      {row(
        {
          role: 'assistant',
          content: proposalText,
          sessionId: 'original-session',
          turnId: 'shape-turn',
          answerEligible: true,
        },
        'conversation-1',
      )}
    </AutomationChatHeldContext.Provider>
  );
  const create = { name: 'Create Task' };
  const view = render(proposal(false));
  expect(await screen.findByRole('button', create)).toBeTruthy();
  view.rerender(proposal(true));
  const brief = screen.getByRole('region', { name: 'Task proposal' });
  expect(brief.textContent).toContain('Steps have counts.');
  expect(brief.textContent).toContain(AUTOMATION_CHAT_HELD_REASON);
  expect(screen.queryByRole('button', create)).toBeNull();
  view.rerender(proposal(false));
  expect(await screen.findByRole('button', create)).toBeTruthy();
});

test.each(['direct', 'relay', 'record'] as const)(
  'keeps a %s proposal readable without using host Task, rating or trace controls',
  async (route) => {
    const previous = deviceSettingsStore.get('developerToolsEnabled');
    deviceSettingsStore.set('developerToolsEnabled', true);
    onTestFinished(() =>
      deviceSettingsStore.set('developerToolsEnabled', previous),
    );
    const transcript = (kind: 'host' | typeof route) => {
      const station = conversationConnection(kind === 'record' ? 'host' : kind);
      return (
        <ConversationConnectionProvider
          value={{
            station,
            apiBase: station.targetApiBase,
            record: kind === 'record' ? { readOnly: true } : undefined,
          }}
        >
          {row(
            {
              role: 'assistant',
              agentSlug: agentId('station'),
              content: proposalText,
              sessionId: 'original-session',
              turnId: 'shape-turn',
              traceId: 'trace-123',
              answerEligible: true,
            },
            'conversation-1',
          )}
        </ConversationConnectionProvider>
      );
    };
    const rating = { name: 'Good response' };
    const create = { name: 'Create Task' };
    const view = render(transcript('host'));
    expect(await screen.findByRole('button', create)).toBeTruthy();
    expect(screen.getByRole('button', rating)).toBeTruthy();
    expect(screen.getByTitle('Trace: trace-123')).toBeTruthy();
    readRatings.mockClear();
    proposalCardProps.length = 0;
    view.rerender(transcript(route));
    const brief = screen.getByRole('region', { name: 'Task proposal' });
    expect(brief.textContent).toContain('Steps have counts.');
    expect(brief.textContent).toContain(
      route === 'record'
        ? 'Open the original chat to create this Task.'
        : 'Open this chat on Receiver to create this Task.',
    );
    expect.soft(screen.queryByRole('button', create)).toBeNull();
    expect.soft(screen.queryByRole('button', rating)).toBeNull();
    expect.soft(screen.queryByTitle('Trace: trace-123')).toBeNull();
    expect.soft(readRatings).not.toHaveBeenCalled();
    expect(proposalCardProps).toHaveLength(0);
  },
);

test('a completed chat answer renders a provisional Task card; user text and incomplete answers cannot offer acceptance', async () => {
  const view = render(
    row(
      {
        role: 'assistant',
        content: proposalText,
        sessionId: 'original-session',
        turnId: 'shape-turn',
        answerEligible: true,
      },
      'conversation-1',
    ),
  );
  expect(
    (await screen.findByRole('region', { name: 'Task proposal' })).textContent,
  ).toContain('Steps have counts.');
  expect(createProposalTask).not.toHaveBeenCalled();
  view.rerender(
    row({ role: 'user', content: proposalText, turnId: 'shape-turn' }),
  );
  expect(screen.queryByRole('region', { name: 'Task proposal' })).toBeNull();
  view.rerender(
    row({
      role: 'assistant',
      content: proposalText,
      turnId: 'shape-turn',
      answerEligible: false,
    }),
  );
  expect(screen.queryByRole('button', { name: 'Create Task' })).toBeNull();
});

test('the proposal card receives the conversation so acceptance can clear shaping after a Session change', async () => {
  proposalCardProps.length = 0;
  render(
    row(
      {
        role: 'assistant',
        content: proposalText,
        sessionId: 'original-session',
        turnId: 'shape-turn',
        answerEligible: true,
      },
      'conversation-1',
    ),
  );
  await screen.findByRole('region', { name: 'Task proposal' });
  expect(proposalCardProps.at(-1)).toMatchObject({
    conversationId: 'conversation-1',
    sessionId: 'original-session',
  });
});

test('the brief stays readable while unavailable proposal controls are retried', async () => {
  proposalControls.unavailable = true;
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    render(
      row({
        role: 'assistant',
        content: proposalText,
        sessionId: 'original-session',
        turnId: 'shape-turn',
        answerEligible: true,
      }),
    );
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('Installer progress')).toBeTruthy();
    expect(screen.getByText('Steps have counts.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create Task' })).toBeNull();
    proposalControls.unavailable = false;
    fireEvent.click(retry);
    expect(
      await screen.findByRole('button', { name: 'Create Task' }),
    ).toBeTruthy();
    expect(createProposalTask).not.toHaveBeenCalled();
  } finally {
    proposalControls.unavailable = false;
    error.mockRestore();
  }
});

test('a proposal with unknown source identity stays readable without offering acceptance', () => {
  const view = render(
    row(
      {
        role: 'assistant',
        content: proposalText,
        turnId: 'shape-turn',
        answerEligible: true,
      },
      'conversation-1',
    ),
  );
  expect(screen.queryByRole('region', { name: 'Task proposal' })).toBeNull();
  expect(view.container.textContent).toContain('station-task-proposal');
});
