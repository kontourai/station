// @vitest-environment jsdom

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { ConversationForkDialog } from '../components/chat-dock/ConversationForkDialog';
import type { AgentData } from '../contexts/AgentsContext';

const useNewChatSelectionModel = vi.fn();
vi.mock('../hooks/useNewChatSelectionModel', () => ({
  useNewChatSelectionModel: (...args: unknown[]) =>
    useNewChatSelectionModel(...args),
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

const claude = {
  slug: 'claude',
  name: 'Claude',
  available: true,
  engineDisplayName: 'Claude Code',
  engineId: 'claude',
  execution: { agentConnectionId: 'claude' },
};
const codex = {
  slug: 'codex',
  name: 'Codex reviewer',
  available: true,
  engineDisplayName: 'Codex',
  engineId: 'codex',
  execution: { agentConnectionId: 'codex' },
};
const offline = {
  slug: 'offline',
  name: 'Offline Agent',
  available: false,
  execution: { agentConnectionId: 'offline' },
};
const MODELS: Record<
  string,
  { id: string; name: string; providerId?: string }[]
> = {
  claude: [
    { id: 'sonnet', name: 'Sonnet' },
    { id: 'opus', name: 'Opus' },
  ],
  codex: [
    { id: 'gpt-5', name: 'GPT-5', providerId: 'openai' },
    { id: 'gpt-6', name: 'GPT-6', providerId: 'openai' },
  ],
};

beforeEach(() => {
  useNewChatSelectionModel.mockReturnValue({
    agentConnections: ['claude', 'codex'].map((id) => ({
      id,
      kind: 'agent',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
    })),
    selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
    stillAnsweringFor: () => [],
    modelsForAgent: (agent: AgentData) => MODELS[agent.slug] ?? [],
    defaultEffectiveModelForAgent: (agent: AgentData) => ({
      id: MODELS[agent.slug]?.[0]?.id,
      source: 'agent default',
    }),
    modelsLoading: false,
    modelConnections: [],
  });
});

function renderFork(
  props: Partial<React.ComponentProps<typeof ConversationForkDialog>> = {},
) {
  const onFork = vi.fn();
  const onClose = vi.fn();
  render(
    <ConversationForkDialog
      title="Fork from here"
      sourceAgentId="codex"
      sourceModel="gpt-6"
      projectSlug="project-a"
      agents={[claude, codex, offline] as unknown as AgentData[]}
      projects={[{ slug: 'project-a', name: 'Project A' }] as never}
      pending={false}
      error={null}
      onFork={onFork}
      onClose={onClose}
      {...props}
    />,
  );
  return { onFork, onClose };
}

const picker = () => screen.getByRole('dialog', { name: 'Agent & model' });
const openPicker = () =>
  fireEvent.click(screen.getByRole('button', { name: /^Agent & model:/ }));
const closePicker = () => fireEvent.keyDown(picker(), { key: 'Escape' });

describe('ConversationForkDialog', () => {
  test('lists only chat-ready Agents, source first and preselected on its turn model', () => {
    const { onFork } = renderFork();
    openPicker();
    const rail = within(
      within(picker()).getByRole('navigation', { name: 'Agents' }),
    );
    expect(rail.getAllByRole('button', { pressed: true })).toEqual([
      rail.getByRole('button', { name: 'Codex reviewer' }),
    ]);
    expect(rail.getByRole('button', { name: 'Claude' })).toBeTruthy();
    expect(rail.queryByRole('button', { name: /offline/i })).toBeNull();
    expect(
      within(picker())
        .getByRole('button', { name: /^GPT-6$/ })
        .getAttribute('aria-current'),
    ).toBe('true');
    closePicker();
    fireEvent.click(
      screen.getByRole('button', { name: 'Fork with Codex reviewer' }),
    );
    expect(onFork).toHaveBeenCalledTimes(1);
    expect(onFork.mock.calls[0][0].slug).toBe('codex');
    expect(onFork.mock.calls[0][1]).toEqual({
      modelOverride: 'gpt-6',
      providerId: 'openai',
      providerType: undefined,
    });
  });

  test('keeps the chat’s own model while its engine still has to say its models, and forks with it', () => {
    const answered = useNewChatSelectionModel();
    // The engine told part of its list; the chat's model is not in it yet.
    useNewChatSelectionModel.mockReturnValue({
      ...answered,
      modelsForAgent: (agent: AgentData) =>
        agent.slug === 'codex' ? [{ id: 'gpt-5', name: 'GPT-5' }] : [],
      stillAnsweringFor: () => [
        { id: 'codex', name: 'Codex', noAnswer: false },
      ],
    });
    const { onFork } = renderFork();
    expect(
      screen.getByRole('button', { name: /^Agent & model:/ }).textContent,
    ).toContain("This chat's model");
    fireEvent.click(
      screen.getByRole('button', { name: 'Fork with Codex reviewer' }),
    );
    expect(onFork.mock.calls[0][1]).toEqual({ modelOverride: 'gpt-6' });
    // Once it has answered, the model is there under its own name.
    useNewChatSelectionModel.mockReturnValue(answered);
    openPicker();
    expect(
      within(picker())
        .getByRole('button', { name: /^GPT-6$/ })
        .getAttribute('aria-current'),
    ).toBe('true');
  });

  test('keeps the chat’s own model when the list loads after the dialog opens', () => {
    const loaded = useNewChatSelectionModel();
    useNewChatSelectionModel.mockReturnValue({
      ...loaded,
      stillAnsweringFor: () => [],
      modelsForAgent: () => [],
      modelsLoading: true,
    });
    const { onFork } = renderFork();
    useNewChatSelectionModel.mockReturnValue(loaded);
    openPicker();
    closePicker();
    fireEvent.click(
      screen.getByRole('button', { name: 'Fork with Codex reviewer' }),
    );
    // Not the Agent's default, which is first in the list.
    expect(onFork.mock.calls[0][1].modelOverride).toBe('gpt-6');
  });

  test('forks to another Agent on that Agent’s default model', () => {
    const { onFork } = renderFork();
    openPicker();
    fireEvent.click(within(picker()).getByRole('button', { name: /^Claude$/ }));
    fireEvent.keyDown(
      within(picker()).getByRole('button', { name: /^Sonnet$/ }),
      { key: 'Enter' },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fork with Claude' }));
    expect(onFork.mock.calls[0][0].slug).toBe('claude');
    expect(onFork.mock.calls[0][1].modelOverride).toBe('sonnet');
  });

  test('a source model the Agent no longer offers settles on its default', () => {
    renderFork({ sourceModel: 'retired-model' });
    expect(
      screen.getByRole('button', {
        name: 'Agent & model: Codex reviewer, GPT-5',
      }),
    ).toBeTruthy();
  });

  test('pending blocks a second fork but Cancel stays available to abort it', () => {
    const { onFork, onClose } = renderFork({ pending: true });
    const submit = screen.getByRole('button', {
      name: 'Forking…',
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(onFork).not.toHaveBeenCalled();
    const cancel = screen.getByRole('button', {
      name: 'Cancel fork',
    }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(false);
    fireEvent.click(cancel);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('a failure stays visible and the same choice can retry', () => {
    const { onFork } = renderFork({ error: 'This chat is too long to fork.' });
    expect(screen.getByRole('alert').textContent).toBe(
      'This chat is too long to fork.',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Fork with Codex reviewer' }),
    );
    expect(onFork).toHaveBeenCalledTimes(1);
  });

  test('says what a fork is in one line, the rest behind Details', () => {
    renderFork();
    expect(
      screen.getByText('Opens a new chat from here. This chat stays as it is.'),
    ).toBeTruthy();
    expect(screen.queryByText(/Messages up to this point/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    expect(screen.getByText(/Messages up to this point/)).toBeTruthy();
  });
});

describe('conversationRefusalMessage', () => {
  test('a coded fork refusal reads as its own words, not the generic fallback', async () => {
    const { conversationRefusalMessage } = await import(
      '../components/chat-dock/conversationRefusalCopy'
    );
    const { CONVERSATION_FORK_REFUSAL_CODES } = await import(
      '@kontourai/station-contracts/orchestration'
    );
    const refusal = Object.assign(
      new Error('Conversation history is incomplete: page limit reached.'),
      {
        status: 409,
        code: CONVERSATION_FORK_REFUSAL_CODES.turnIncomplete,
        stationEnvelope: true,
      },
    );
    expect(conversationRefusalMessage(refusal)).toBe(
      'This answer didn’t finish, so it can’t be forked. Fork from a completed answer.',
    );
    const { CONVERSATION_HANDOFF_REFUSAL_CODES } = await import(
      '@kontourai/station-contracts/orchestration'
    );
    // Every fork and handoff refusal code has copy of its own.
    for (const code of [
      ...Object.values(CONVERSATION_FORK_REFUSAL_CODES),
      ...Object.values(CONVERSATION_HANDOFF_REFUSAL_CODES),
    ]) {
      if (code === CONVERSATION_FORK_REFUSAL_CODES.invalidRequest) continue;
      expect(
        conversationRefusalMessage(Object.assign(new Error('x'), { code })),
      ).not.toBe('Try again in a moment.');
    }
  });
});
