import { readFileSync } from 'node:fs';
import type { SkillExperienceDefinitionV1 } from '@kontourai/station-contracts/skill-experience';
import { describe, expect, test } from 'vitest';
import { conversationConnection } from '../components/conversation/__tests__/fixtures';
import type { ChatUIState } from '../contexts/active-chats-state';
import {
  assignConversationIdState,
  boundQueuedMessages,
  clearEphemeralMessagesState,
  clearInputState,
  clearQueueState,
  createDefaultChatState,
  createEphemeralMessageState,
  hydrateActiveChats,
  mergeChatUpdates,
  removeQueuedMessageState,
  reorderQueuedMessageState,
  serializeActiveChats,
} from '../contexts/active-chats-state';
import {
  readRetainedChatTranscript,
  retainChatTranscript,
} from '../lib/retained-chat-transcript';
import type { PlanArtifact } from '../utils/planArtifacts';

describe('active chat state helpers', () => {
  test('remote retained text survives reload without becoming live messages or authority', () => {
    const station = conversationConnection('relay');
    const retained = retainChatTranscript(station.binding, 'conversation', [
      {
        role: 'assistant',
        content: 'answer',
        contentParts: [
          { type: 'text', content: 'Before the tool.' },
          { type: 'tool-invocation', args: { secret: 'tool arguments' } },
          { type: 'text', content: 'After the tool.' },
        ],
      },
    ]);
    const chat = createDefaultChatState({
      agentSlug: 'agent',
      agentName: 'Agent',
      title: 'Remote',
      conversationId: 'conversation',
      stationBinding: station.binding,
    });
    chat.retainedTranscript = retained;
    const restored = hydrateActiveChats(
      serializeActiveChats({ tab: chat }),
    ).tab;
    expect(restored.retainedTranscript?.messages).toEqual([
      { role: 'assistant', content: 'Before the tool.' },
      { role: 'assistant', content: 'After the tool.' },
    ]);
    expect(restored.messages ?? []).toEqual([]);
    expect(JSON.stringify(restored.retainedTranscript)).not.toContain('secret');
    expect(
      readRetainedChatTranscript(
        retained,
        conversationConnection('direct').binding,
        'conversation',
      ),
    ).toBeUndefined();
    expect(
      readRetainedChatTranscript(
        retained,
        station.binding,
        'another-conversation',
      ),
    ).toBeUndefined();
    expect(
      readRetainedChatTranscript(
        retained,
        conversationConnection('host').binding,
        'conversation',
      ),
    ).toBeUndefined();
  });
  test('restoring remote tabs ignores extra parts on persisted text rows', () => {
    const { binding } = conversationConnection('relay');
    const savedTab = (id: string) => ({
      sessionId: id,
      conversationId: id,
      stationBinding: binding,
      agentSlug: 'agent',
      retainedTranscript: retainChatTranscript(binding, id, [
        { role: 'assistant', content: id },
      ]),
    });
    const first = savedTab('first');
    const restored = hydrateActiveChats([
      {
        ...first,
        retainedTranscript: {
          ...first.retainedTranscript,
          messages: [
            {
              role: 'assistant',
              content: 'Readable',
              contentParts: [{ type: 'text', content: { length: 65537 } }],
            },
          ],
        },
      },
      savedTab('next'),
    ]);
    expect(restored.first.retainedTranscript?.messages).toEqual([
      { role: 'assistant', content: 'Readable' },
    ]);
    expect(restored.first.messages ?? []).toEqual([]);
    expect(restored.next.retainedTranscript?.messages).toEqual([
      { role: 'assistant', content: 'next' },
    ]);
  });
  test('retained text is bounded and discards unsupported persisted material', () => {
    const station = conversationConnection('relay');
    const copy = retainChatTranscript(
      station.binding,
      'conversation',
      Array.from({ length: 50 }, (_, i) => ({
        role: 'assistant' as const,
        content: `${i}:${'文'.repeat(4000)}`,
      })),
    );
    expect(copy.messages.length).toBeLessThanOrEqual(40);
    expect(
      new TextEncoder().encode(copy.messages.map((row) => row.content).join(''))
        .length,
    ).toBeLessThanOrEqual(64 * 1024);
    expect(copy.messages.at(-1)?.content).toContain('49:');
    expect(
      readRetainedChatTranscript(
        {
          ...copy,
          messages: [
            null,
            { role: 'tool', content: 'private' },
            { role: 'assistant', content: 'Readable' },
          ],
        },
        station.binding,
        'conversation',
      )?.messages,
    ).toEqual([{ role: 'assistant', content: 'Readable' }]);
  });
  test('a host binding alone does not turn an unused host draft into persisted work', () => {
    const chat = createDefaultChatState({
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'New chat',
      stationBinding: {
        version: 1,
        environmentId: 'host',
        stationName: 'Host',
        affinity: { kind: 'host' },
      },
    });
    expect(serializeActiveChats({ draft: chat })).toEqual([]);
  });
  test('creates default chat state with metadata merged in', () => {
    expect(
      createDefaultChatState({
        agentSlug: 'planner',
        agentName: 'Planner',
        title: 'Planning',
        conversationId: 'conv-1',
        projectSlug: 'proj',
        projectName: 'Project',
        provider: 'anthropic',
        model: 'sonnet',
        providerOptions: { temperature: 0.2 },
      }),
    ).toMatchObject({
      input: '',
      attachments: [],
      queuedMessages: [],
      inputHistory: [],
      provider: 'anthropic',
      providerOptions: { temperature: 0.2 },
      orchestrationSessionStarted: false,
      agentSlug: 'planner',
      title: 'Planning',
      conversationId: 'conv-1',
      model: 'sonnet',
      projectSlug: 'proj',
      projectName: 'Project',
    });
  });

  test('a restricted start retains its choice with queued drafts but never carries it to follow-ups', () => {
    const draft = {
      ...createDefaultChatState(),
      agentSlug: 'assistant',
      initialChatMemoryMode: 'temporary' as const,
      queuedMessages: ['Follow-up'],
    };
    const restored = hydrateActiveChats(serializeActiveChats({ draft })).draft;
    expect(restored.initialChatMemoryMode).toBe('temporary');
    expect(
      assignConversationIdState(restored, 'confirmed').initialChatMemoryMode,
    ).toBeUndefined();
  });
  test('hydrates and serializes only conversation-backed sessions', () => {
    const planArtifact: PlanArtifact = {
      source: 'reasoning',
      rawText: '✅ First\n🔄 Second',
      steps: [
        { content: 'First', status: 'completed' },
        { content: 'Second', status: 'in_progress' },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const chats = hydrateActiveChats([
      {
        sessionId: 'draft:1',
        conversationId: 'conv-draft',
        agentSlug: 'planner',
        inputHistory: ['/resume'],
        currentModeId: 'plan',
        planArtifact,
      },
      {
        sessionId: 'ephemeral:1',
        conversationId: undefined as never,
        agentSlug: 'planner',
      } as never,
    ]);

    expect(chats['draft:1']).toMatchObject({
      input: '',
      inputHistory: ['/resume'],
      provider: undefined,
      ephemeralMessages: [],
      currentModeId: 'plan',
      planArtifact,
    });

    expect(
      serializeActiveChats({
        ...chats,
        'draft:1': {
          ...chats['draft:1'],
          model: 'sonnet',
        },
      }),
    ).toEqual([
      expect.objectContaining({
        sessionId: 'draft:1',
        conversationId: 'conv-draft',
        agentSlug: 'planner',
        model: 'sonnet',
        currentModeId: 'plan',
        planArtifact,
      }),
    ]);
  });

  // archive#1566: title round-trips through serialize -> hydrate, and a
  // title change is itself a persist-worthy update, so a reload shows the
  // real title immediately instead of falling back to a stale default while
  // the conversation list refetches.
  test('station#3300: a persisted LIVE orchestrationStatus is not resurrected as a claim of in-flight work', () => {
    // The resume defect: `orchestrationStatus: 'running'` was persisted
    // mid-turn, the turn settled while the app was hidden, and a webview
    // reload restored the stale claim — with `orchestrationTurnOpen`,
    // `status`, and `streamingMessage` all deliberately NOT persisted, the
    // restored flag was a label nothing could re-derive, and the chat
    // rendered "Working…" under its own settled answer. Fail closed: a
    // rehydrated chat cannot claim work it cannot verify; the SSE
    // snapshot/state-changed sync supplies the true value after connect.
    const hydrate = (orchestrationStatus?: string) =>
      hydrateActiveChats([
        {
          sessionId: 's1',
          conversationId: 'c1',
          agentSlug: 'planner',
          createdAt: 1,
          orchestrationSessionStarted: true,
          orchestrationStatus,
          providerOptions: {},
          sessionAutoApprove: [],
          inputHistory: [],
          planArtifact: null,
          flowRun: null,
        } as any,
      ]).s1;

    expect(hydrate('running').orchestrationStatus).toBeUndefined();
    expect(hydrate('awaiting-approval').orchestrationStatus).toBeUndefined();
    // Settled statuses are facts about the past, not live claims — they
    // survive the round trip unchanged.
    expect(hydrate('errored').orchestrationStatus).toBe('errored');
    expect(hydrate('exited').orchestrationStatus).toBe('exited');
    expect(hydrate('idle').orchestrationStatus).toBe('idle');
    expect(hydrate(undefined).orchestrationStatus).toBeUndefined();
  });

  test('station#1566: title round-trips through serializeActiveChats -> hydrateActiveChats', () => {
    const [persisted] = serializeActiveChats({
      'chat:1': {
        ...createDefaultChatState(),
        agentSlug: 'planner',
        conversationId: 'conv-1',
        title: 'Deploying the app to production',
      },
    });

    expect(persisted).toMatchObject({
      title: 'Deploying the app to production',
    });
    expect(hydrateActiveChats([persisted])['chat:1']).toMatchObject({
      title: 'Deploying the app to production',
    });
  });

  test('#5463: the app a chat was sent from survives a reload', () => {
    const [persisted] = serializeActiveChats({
      'chat:1': {
        ...createDefaultChatState(),
        agentSlug: 'enterprise-assistant',
        conversationId: 'conv-1',
        sentFromApp: 'Enterprise',
      },
    });
    expect(hydrateActiveChats([persisted])['chat:1']).toMatchObject({
      sentFromApp: 'Enterprise',
    });
  });

  test('a peer chat retains its receiver binding and uncertain message without becoming a local conversation', () => {
    const peerChat = {
      environmentId: 'desktop-win',
      stationName: 'desktop-win',
      conversationId: 'receiver-conversation',
      agentId: 'codex',
      projectSlug: 'windows-checkout',
      pending: { id: 'one-message', text: 'Inspect this', dispatched: true },
    };
    const saved = serializeActiveChats({
      remote: {
        ...createDefaultChatState(),
        agentSlug: 'codex',
        projectSlug: 'source-project',
        peerChat,
      },
    });
    const restored = hydrateActiveChats(saved).remote!;
    expect(restored.peerChat).toEqual(peerChat);
    expect(restored.conversationId).toBeUndefined();
    expect(restored.projectSlug).toBe('source-project');
    expect(restored.conversationOpenPending).toBe(false);
    for (const malformed of [{}, null, { environmentId: 'desktop-win' }]) {
      const invalid = hydrateActiveChats([
        { ...saved[0], peerChat: malformed },
      ]);
      expect(invalid.remote?.peerChat).toBeUndefined();
      expect(invalid.remote?.peerChatInvalid).toBe(true);
      expect(
        hydrateActiveChats(serializeActiveChats(invalid)).remote
          ?.peerChatInvalid,
      ).toBe(true);
    }
  });

  test('#749 reload persists only the last child identity and fails closed pending a fresh open resolution', () => {
    const [persisted] = serializeActiveChats({
      'chat:749': {
        ...createDefaultChatState(),
        agentSlug: 'planner',
        conversationId: 'cool-conversation',
        currentSessionId: 'cool-conversation:child:2',
        executionOnCurrentStation: true,
        conversationOpenState: {
          status: 'resolved',
          conversation: {
            id: 'cool-conversation',
            source: 'runtime',
            agentSlug: 'planner' as any,
            title: 'Cool',
            createdAt: '2026-08-01T00:00:00.000Z',
            updatedAt: '2026-08-01T00:01:00.000Z',
            messageCount: 2,
            mutable: false,
            answerability: { answerable: true },
          },
          currentSessionId: 'cool-conversation:child:2',
          transcript: { available: true, owner: 'runtime', messageCount: 2 },
          canContinue: true,
          answerability: { answerable: true },
          recoveryActions: [],
        },
      },
    });

    expect(persisted).toMatchObject({
      currentSessionId: 'cool-conversation:child:2',
      executionOnCurrentStation: true,
    });
    expect(persisted).not.toHaveProperty('conversationOpenState');
    expect(hydrateActiveChats([persisted])['chat:749']).toMatchObject({
      currentSessionId: 'cool-conversation:child:2',
      executionOnCurrentStation: true,
      conversationOpenPending: true,
    });
    expect(hydrateActiveChats([persisted])['chat:749']).not.toHaveProperty(
      'conversationOpenState',
    );
  });

  test('station#2460: picker requests survive the sessionStorage round trip', () => {
    const [persisted] = serializeActiveChats({
      'chat:1': {
        ...createDefaultChatState(),
        agentSlug: 'planner',
        conversationId: 'conv-1',
        requestedModel: 'gpt-5',
        requestedModelSource: 'session override',
        requestedProviderOptions: { effort: 'high' },
      },
    });
    expect(hydrateActiveChats([persisted])['chat:1']).toMatchObject({
      requestedModel: 'gpt-5',
      requestedModelSource: 'session override',
      requestedProviderOptions: { effort: 'high' },
    });
  });

  test('station#2460: a legacy persisted payload without picker-request fields hydrates cleanly', () => {
    const hydrated = hydrateActiveChats([
      {
        sessionId: 'legacy:1',
        conversationId: 'conv-legacy',
        agentSlug: 'planner',
        title: 'Legacy chat',
        model: 'agent-default',
      },
    ]);

    expect(hydrated['legacy:1']).toMatchObject({
      model: 'agent-default',
      requestedModel: undefined,
      requestedProviderOptions: undefined,
    });
  });

  test('station#1566: a title change triggers persist', () => {
    const result = mergeChatUpdates(
      {
        input: '',
        attachments: [],
        queuedMessages: [],
        inputHistory: [],
      },
      { title: 'A generated title' },
    );

    expect(result).toEqual({
      chat: expect.objectContaining({ title: 'A generated title' }),
      shouldPersist: true,
      droppedQueuedMessages: [],
    });
  });

  test('persists the default provider separately from a per-chat provider override', () => {
    const [persisted] = serializeActiveChats({
      'chat:1': {
        ...createDefaultChatState(),
        agentSlug: 'planner',
        conversationId: 'conv-1',
        providerId: 'bedrock-prod',
        defaultProviderId: 'codex-work',
      },
    });

    expect(persisted).toMatchObject({
      providerId: 'bedrock-prod',
      defaultProviderId: 'codex-work',
    });
    expect(hydrateActiveChats([persisted])['chat:1']).toMatchObject({
      providerId: 'bedrock-prod',
      defaultProviderId: 'codex-work',
    });
  });

  test('hydrateActiveChats preserves clean executionMode values', () => {
    const chats = hydrateActiveChats([
      {
        sessionId: 'station-agent',
        conversationId: 'conv-station',
        agentSlug: 'planner',
        executionMode: 'station',
      },
      {
        sessionId: 'external-agent',
        conversationId: 'conv-external',
        agentSlug: 'planner',
        executionMode: 'external',
      },
    ]);

    expect(chats['station-agent'].executionMode).toBe('station');
    expect(chats['external-agent'].executionMode).toBe('external');
  });

  test('merges updates and resets history when input changes', () => {
    const result = mergeChatUpdates(
      {
        input: 'draft',
        attachments: [],
        queuedMessages: [],
        inputHistory: [],
        historyIndex: 2,
      },
      { input: 'changed' },
    );

    expect(result).toEqual({
      chat: expect.objectContaining({
        input: 'changed',
        historyIndex: -1,
      }),
      shouldPersist: false,
      droppedQueuedMessages: [],
    });
  });

  test('persists plan artifact updates', () => {
    const planArtifact: PlanArtifact = {
      source: 'assistant',
      rawText: '- First\n- Second',
      steps: [
        { content: 'First', status: 'pending' },
        { content: 'Second', status: 'pending' },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const result = mergeChatUpdates(
      {
        input: '',
        attachments: [],
        queuedMessages: [],
        inputHistory: [],
      },
      { planArtifact },
    );

    expect(result).toEqual({
      chat: expect.objectContaining({ planArtifact }),
      shouldPersist: true,
      droppedQueuedMessages: [],
    });
  });

  test('creates ephemeral messages carrying an action (station#1292: every failure-path notice, including one with a Retry/Continue/Discard action, now goes through this single assignment path)', () => {
    const handler = () => {};
    const next = createEphemeralMessageState(
      {
        input: '',
        attachments: [],
        queuedMessages: [],
        inputHistory: [],
        agentSlug: 'planner',
        conversationId: 'conv-42',
        ephemeralMessages: [],
      },
      {
        role: 'system',
        endsWhen: 'dismissed',
        content: 'Something failed',
        action: { label: 'Retry', handler },
      },
      () => 100,
      () => 'seed',
      () => [],
      'conv-42',
    );

    expect(next?.ephemeralMessages?.[0]).toMatchObject({
      content: 'Something failed',
      ephemeral: true,
      action: { label: 'Retry', handler },
    });
    expect(typeof next?.ephemeralMessages?.[0]?.id).toBe('string');
    expect(typeof next?.ephemeralMessages?.[0]?.timestamp).toBe('number');
  });

  test('station#1292: ephemeral messages are never persisted — serializeActiveChats omits the field entirely', () => {
    const chat: ChatUIState = {
      ...createDefaultChatState(),
      agentSlug: 'planner',
      conversationId: 'conv-persist',
      ephemeralMessages: [
        { role: 'system', content: 'transient notice', ephemeral: true },
      ],
    };

    const [persisted] = serializeActiveChats({ 'planner:1': chat });

    expect(persisted).not.toHaveProperty('ephemeralMessages');
  });

  test('station#1292: hydrateActiveChats always starts with no ephemeral messages, even for a legacy payload that still carries the field', () => {
    const chats = hydrateActiveChats([
      {
        sessionId: 'legacy:1',
        conversationId: 'conv-legacy',
        agentSlug: 'planner',
        // A pre-archive#1292 sessionStorage payload could still have this field —
        // hydrate must discard it rather than resurrect a stale notice.
        ephemeralMessages: [
          { role: 'system', content: 'stale notice from before reload' },
        ],
      } as never,
    ]);

    expect(chats['legacy:1'].ephemeralMessages).toEqual([]);
  });

  test('persists a byte-free attachment stage snapshot for reconnect', () => {
    const [persisted] = serializeActiveChats({
      'planner:1': {
        ...createDefaultChatState({
          agentSlug: 'planner',
          agentName: 'Planner',
          conversationId: 'conv-1',
          title: 'Plan',
        }),
        attachmentStages: [
          {
            clientAttachmentId: 'file-1',
            name: 'notes.txt',
            mimeType: 'text/plain',
            size: 2,
            state: 'complete',
            progress: 1,
            stageId: 'stage-1',
            delivery: 'staged',
            reference: {
              stageId: 'stage-1',
              clientAttachmentId: 'file-1',
              source: 'current-composer',
              kind: 'file',
              name: 'notes.txt',
              mimeType: 'text/plain',
              size: 2,
              digest:
                'sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              expiresAt: '2030-01-01T00:00:00.000Z',
            },
          },
        ],
      },
    });
    expect(JSON.stringify(persisted)).not.toMatch(/data:|uploadGrant|grant/i);
    expect(persisted.attachmentStages?.[0]).toMatchObject({
      stageId: 'stage-1',
    });
  });

  test('simple state transforms preserve immutability', () => {
    const chat: ChatUIState = {
      ...createDefaultChatState(),
      input: 'draft',
      attachments: [
        { id: 'a1', name: 'file', type: 'text/plain', size: 1, data: '' },
      ],
      queuedMessages: ['a', 'b'],
      ephemeralMessages: [{ role: 'assistant', content: 'hi' }],
    };

    const before = structuredClone(chat);
    const transforms: Array<[ChatUIState, Partial<ChatUIState>]> = [
      [clearInputState(chat), { input: '', attachments: [] }],
      [clearQueueState(chat), { queuedMessages: [] }],
      [clearEphemeralMessagesState(chat), { ephemeralMessages: [] }],
      [
        assignConversationIdState(chat, 'conv-new'),
        { conversationId: 'conv-new' },
      ],
      [removeQueuedMessageState(chat, 0), { queuedMessages: ['b'] }],
    ];

    for (const [result, expected] of transforms) {
      expect(result).toMatchObject(expected);
      expect(result).not.toBe(chat);
    }
    expect(chat).toEqual(before);
  });

  describe('assignConversationIdState title (#4266)', () => {
    const fresh = (overrides: Partial<ChatUIState>): ChatUIState => ({
      ...createDefaultChatState(),
      title: 'New chat',
      ...overrides,
    });

    test('names a chat from its first meaningful message when its first send is confirmed', () => {
      expect(
        assignConversationIdState(
          fresh({
            messages: [
              { role: 'user', content: 'Continue' },
              { role: 'user', content: 'Fix the dock header' },
            ] as ChatUIState['messages'],
          }),
          'conv-1',
        ),
      ).toMatchObject({
        conversationId: 'conv-1',
        title: 'Fix the dock header',
      });
    });

    test('a system error marker never names the chat', () => {
      const marker =
        "[SYSTEM_EVENT] [CHAT_ERROR:model_not_advertised] ACP model option unavailable: connection 'kiro-kas' did not advertise a model configuration option or model list for this session.";
      expect(
        assignConversationIdState(
          fresh({
            messages: [
              { role: 'user', content: marker },
            ] as ChatUIState['messages'],
          }),
          'c',
        ).title,
      ).toBe('New chat');
      expect(
        assignConversationIdState(
          fresh({
            messages: [
              { role: 'user', content: marker },
              { role: 'user', content: 'Fix the dock header' },
            ] as ChatUIState['messages'],
          }),
          'c',
        ).title,
      ).toBe('Fix the dock header');
    });

    test('keeps an existing title, an already-assigned conversation, and a low-content-only chat untitled', () => {
      const messages = [
        { role: 'user', content: 'Fix the dock header' },
      ] as ChatUIState['messages'];
      expect(
        assignConversationIdState(fresh({ title: 'Renamed', messages }), 'c')
          .title,
      ).toBe('Renamed');
      expect(
        assignConversationIdState(
          fresh({ conversationId: 'c-old', messages }),
          'c-new',
        ).title,
      ).toBe('New chat');
      expect(
        assignConversationIdState(
          fresh({
            messages: [
              { role: 'user', content: 'ok' },
            ] as ChatUIState['messages'],
          }),
          'c',
        ).title,
      ).toBe('New chat');
    });
  });

  describe('reorderQueuedMessageState (#613)', () => {
    const chatWithQueue = (queuedMessages: string[]): ChatUIState => ({
      ...createDefaultChatState(),
      queuedMessages,
    });

    test('moves a message from one index to another', () => {
      const chat = chatWithQueue(['a', 'b', 'c']);
      expect(reorderQueuedMessageState(chat, 0, 2)).toEqual(
        expect.objectContaining({ queuedMessages: ['b', 'c', 'a'] }),
      );
      expect(reorderQueuedMessageState(chat, 2, 0)).toEqual(
        expect.objectContaining({ queuedMessages: ['c', 'a', 'b'] }),
      );
    });

    test('swaps adjacent messages (the moveUp/moveDown case)', () => {
      const chat = chatWithQueue(['a', 'b', 'c']);
      expect(reorderQueuedMessageState(chat, 1, 0)).toEqual(
        expect.objectContaining({ queuedMessages: ['b', 'a', 'c'] }),
      );
      expect(reorderQueuedMessageState(chat, 1, 2)).toEqual(
        expect.objectContaining({ queuedMessages: ['a', 'c', 'b'] }),
      );
    });

    test('clamps an out-of-range toIndex into the valid range', () => {
      const chat = chatWithQueue(['a', 'b', 'c']);
      expect(reorderQueuedMessageState(chat, 0, 99)).toEqual(
        expect.objectContaining({ queuedMessages: ['b', 'c', 'a'] }),
      );
      expect(reorderQueuedMessageState(chat, 2, -99)).toEqual(
        expect.objectContaining({ queuedMessages: ['c', 'a', 'b'] }),
      );
    });

    test('is a no-op that returns the identical chat object when fromIndex is out of range', () => {
      const chat = chatWithQueue(['a', 'b']);
      expect(reorderQueuedMessageState(chat, -1, 0)).toBe(chat);
      expect(reorderQueuedMessageState(chat, 2, 0)).toBe(chat);
    });

    test('is a no-op that returns the identical chat object at either boundary (moveUp at 0, moveDown at length-1)', () => {
      const chat = chatWithQueue(['a', 'b', 'c']);
      // moveUp(0) → reorder(0, -1): clamps to 0, same position.
      expect(reorderQueuedMessageState(chat, 0, -1)).toBe(chat);
      // moveDown(2) → reorder(2, 3): clamps to 2, same position.
      expect(reorderQueuedMessageState(chat, 2, 3)).toBe(chat);
    });
  });
});

// a queued follow-up is user-authored content Station is holding
// on the user's behalf. Hydration always started it empty and serialization
// omitted it entirely, so a reload destroyed both the retained text and the
// reason it was retained.
describe('queued follow-ups survive a reload (UX audit T3)', () => {
  test('several long messages wait whole', () => {
    const long = ['a', 'b', 'c', 'd', 'e'].map((x) => x.repeat(200_000));
    expect(boundQueuedMessages(long)).toEqual({ kept: long, dropped: [] });
  });

  const chats = {
    s1: {
      ...createDefaultChatState({
        agentSlug: 'claude',
        agentName: 'Claude Code',
        title: 'New chat',
        conversationId: 'conv-t3',
      }),
      queuedMessages: ['and then run the tests', 'then summarise'],
      queuedMessageFailure: {
        message:
          'This conversation was started without a workspace, so it cannot be continued inside one.',
        code: 'continuation_workspace_unbound',
        at: 1_760_000_000_000,
      },
    } as ChatUIState,
  };

  // archive#3706: a permanently refused follow-up has NO queue row left, so
  // the unsent record is its only durable copy. Same principle.
  test('unsent records round-trip through storage', () => {
    const withUnsent = {
      s1: {
        ...chats.s1,
        unsentMessages: [
          {
            id: 'unsent-1',
            content: 'the follow-up that was refused',
            reason:
              'This chat had already ended when Station tried to send it.',
            at: 1_760_000_000_001,
          },
        ],
      } as ChatUIState,
    };
    const persisted = serializeActiveChats(withUnsent);
    expect(persisted[0]?.unsentMessages).toEqual(withUnsent.s1.unsentMessages);
    const rehydrated = hydrateActiveChats(persisted);
    expect(rehydrated.s1?.unsentMessages).toEqual(withUnsent.s1.unsentMessages);
  });

  // archive#3706: a drop can land while a new chat is still
  // awaiting conversation promotion; filtering conversation-less chats out of
  // serialization silently destroyed the record's ONLY durable copy.
  test('a chat holding unsent records is persisted even before conversation promotion', () => {
    const preChats = {
      fresh: {
        ...createDefaultChatState({
          agentSlug: 'codex',
          agentName: 'Codex',
          title: 'New chat',
        }),
        unsentMessages: [
          {
            id: 'unsent-pre-promotion',
            content: 'held text',
            reason: 'Refused.',
            at: 1,
          },
        ],
      } as ChatUIState,
    };
    expect(preChats.fresh.conversationId).toBeUndefined();

    const persisted = serializeActiveChats(preChats);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.unsentMessages?.[0]?.content).toBe('held text');

    const rehydrated = hydrateActiveChats(persisted);
    expect(rehydrated.fresh?.unsentMessages?.[0]?.content).toBe('held text');
    expect(rehydrated.fresh?.conversationId).toBeUndefined();
  });

  // …and a conversation-less chat WITHOUT them stays unpersisted — the
  // filter widened for exactly one reason, not for every transient chat.
  test('a conversation-less chat without unsent records is still not persisted', () => {
    const transientChats = {
      transient: createDefaultChatState({
        agentSlug: 'codex',
        agentName: 'Codex',
        title: 'New chat',
      }),
    };
    expect(serializeActiveChats(transientChats)).toHaveLength(0);
  });

  test('a chat with no unsent records serializes without the field', () => {
    const persisted = serializeActiveChats(chats);
    expect(persisted[0]).not.toHaveProperty('unsentMessages');
    expect(hydrateActiveChats(persisted).s1).not.toHaveProperty(
      'unsentMessages',
    );
  });

  test('the retained messages and the refusal round-trip through storage', () => {
    const persisted = serializeActiveChats(chats);
    expect(persisted[0]?.queuedMessages).toEqual([
      'and then run the tests',
      'then summarise',
    ]);
    expect(persisted[0]?.queuedMessageFailure?.code).toBe(
      'continuation_workspace_unbound',
    );

    const rehydrated = hydrateActiveChats(persisted);
    expect(rehydrated.s1?.queuedMessages).toEqual([
      'and then run the tests',
      'then summarise',
    ]);
    expect(rehydrated.s1?.queuedMessageFailure).toEqual(
      chats.s1.queuedMessageFailure,
    );
    expect(
      rehydrated.s1?.queuedMessageMetadata?.map(
        (item) => item.originUnverified,
      ),
    ).toEqual([true, true]);
  });

  test('an uncertain inbox steer keeps its reconciliation identity across reload', () => {
    const state = {
      ...chats.s1,
      queuedMessages: ['steer'],
      queuedMessageMetadata: [
        {
          id: 'steer-key',
          mode: 'steer' as const,
          delivery: 'indeterminate' as const,
          inboxSteerConversationId: 'conversation-a',
        },
      ],
    };
    const restored = hydrateActiveChats(serializeActiveChats({ s1: state }));
    expect(restored.s1?.queuedMessageMetadata).toMatchObject([
      {
        id: 'steer-key',
        delivery: 'indeterminate',
        inboxSteerConversationId: 'conversation-a',
      },
    ]);
  });

  test('a chat with no queue rehydrates with an empty one and no stale reason', () => {
    const rehydrated = hydrateActiveChats([
      {
        sessionId: 's2',
        conversationId: 'conv-empty',
        agentSlug: 'claude',
      },
    ]);
    expect(rehydrated.s2?.queuedMessages).toEqual([]);
    expect(rehydrated.s2?.queuedMessageFailure).toBeUndefined();
  });
});

describe('source-bound unsent visual skill persistence', () => {
  test('retains a prepared chat without a conversation and refuses malformed restored intent', () => {
    const definition: SkillExperienceDefinitionV1 = JSON.parse(
      readFileSync(
        new URL(
          '../../../examples/visual-skill-experience/io.kontourai.station/experiences/stress-test-idea.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    definition.inputs.push({
      id: 'notes',
      kind: 'attachments',
      label: 'Notes',
      required: false,
      maxCount: 2,
      provenance: {
        origin: 'station-added',
        explanation: 'Explicit file role.',
      },
    });
    const draft = {
      attachmentAssignments: { notes: ['composer-file-1'] },
      namespace: 'station-authority-1',
      apiBase: 'http://station.test',
      definition,
      start: {
        identity: {
          pluginId: 'example',
          pluginVersion: '1.0.0',
          experienceId: definition.id,
          incarnation: 'installation-1',
          materialization: 'materialization-1',
          contentDigest: 'digest-1',
          definitionDigest: 'definition-1',
        },
        inputs: { idea: 'My edited idea' },
      },
    };
    const saved = serializeActiveChats({
      'prepared-1': {
        ...createDefaultChatState({
          agentSlug: 'planner',
          agentName: 'Planner',
          title: 'New chat',
          projectSlug: 'project-1',
          requestedModel: 'model-1',
        }),
        skillExperienceDraft: draft,
        skillExperienceMode: 'alongside',
      },
    });
    expect(saved).toHaveLength(1);
    expect(hydrateActiveChats(saved)['prepared-1']).toMatchObject({
      skillExperienceDraft: {
        namespace: draft.namespace,
        apiBase: draft.apiBase,
        start: draft.start,
        attachmentAssignments: draft.attachmentAssignments,
        definition: {
          id: definition.id,
          title: definition.title,
          purpose: definition.purpose,
          example: definition.example,
          inputs: definition.inputs,
          presentation: {
            modes: definition.presentation.modes,
            defaultMode: definition.presentation.defaultMode,
          },
        },
      },
      projectSlug: 'project-1',
      requestedModel: 'model-1',
      skillExperienceMode: 'alongside',
    });
    expect(saved[0]).not.toHaveProperty('grant');
    expect(
      hydrateActiveChats(saved)['prepared-1'].skillExperienceDraft,
    ).not.toHaveProperty('definition.skills');
    const malformed = {
      ...saved[0],
      skillExperienceDraft: {
        ...draft,
        definition: { ...definition, id: 'other' },
      },
    };
    const restored = hydrateActiveChats([malformed]);
    expect(restored['prepared-1'].skillExperienceDraft).toBeUndefined();
    expect(restored['prepared-1'].skillExperienceDraftInvalid).toBe(true);
    expect(serializeActiveChats(restored)).toHaveLength(1);
  });
});
