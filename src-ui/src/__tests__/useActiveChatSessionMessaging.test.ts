import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import type { SkillExperienceDefinitionV1 } from '@kontourai/station-contracts/skill-experience';
import { projectChatDefaultsQueryKey } from '@kontourai/station-sdk';
import {
  authenticatedFetch,
  ForegroundMessageQueuedError,
  getJson,
} from '@kontourai/station-sdk/client';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { createElement, useState } from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { resetAttachmentObjectUrls } from '../components/chat/attachment-object-urls';
import { SkillExperienceForm } from '../components/skill-experiences/SkillExperienceForm';

const memoryNotice = vi.hoisted(() => ({
  showToast: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock('../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ToastContext')>()),
  useToast: () => memoryNotice,
}));
vi.mock('../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/NavigationContext')>()),
  useNavigationOptional: () => memoryNotice,
}));

const authorityFixture = vi.hoisted(() => ({
  namespace: 'authority-1',
  status: 'verified',
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => authorityFixture,
}));

// The rendered bubble below asks only about its attachment chip: its avatar
// reads the signed-in account.
vi.mock('../components/icons/UserIcon', () => ({ UserIcon: () => null }));
// Its file chip resolves a blob reference against the Station it talks to.
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useApiBase: () => ({ apiBase: 'http://api.test' }),
}));

const accountPreferenceFixture = vi.hoisted(() => ({
  status: 'account',
  saving: false,
  savingNonPickerPreferences: undefined as boolean | undefined,
  whenSaved: undefined as undefined | (() => Promise<boolean>),
  requestScope: undefined as
    | { apiBase: string; authorityKey: string; isCurrent: () => boolean }
    | undefined,
  data: {
    schemaVersion: 1,
    values: {
      interactiveApprovalModes: {} as Record<string, string>,
      interactiveApprovalDefault: undefined as
        | 'ask'
        | 'auto'
        | 'never'
        | undefined,
    },
  },
}));
// #4518: the managed approval ceiling the connected Station reports.
const managedCeilingFixture = vi.hoisted(() => ({
  current: undefined as 'ask' | 'auto' | undefined,
}));
vi.mock('../contexts/ManagedPolicyContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../contexts/ManagedPolicyContext')
  >()),
  useManagedApprovalCeiling: () => ({ ceiling: managedCeilingFixture.current }),
}));

// Each render holds the preferences as they were at that render, so a send
// that waited is told apart from one that read the latest.
vi.mock('../contexts/AccountPreferencesContext', () => ({
  useAccountPreferences: () => ({
    ...accountPreferenceFixture,
    data: {
      ...accountPreferenceFixture.data,
      values: { ...accountPreferenceFixture.data.values },
    },
  }),
}));
const outboundQueueMode = vi.hoisted(() => ({ useActual: false }));
/** The first send's bounded read of a Project answer it does not have. */
const getProjectChatDefaultsMock = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<unknown> => {
    throw new Error('chat defaults unreadable');
  }),
);

class CodedOrchestrationError extends Error {
  readonly stationEnvelope = true;
  constructor(
    readonly status: number,
    readonly serverMessage: string,
    readonly code: string,
  ) {
    super(serverMessage);
  }
}

const sendExecutionMessageMock = vi.fn();
const submitConversationSteerMock = vi.fn();
const readConversationInboxHeadMock = vi.fn();
const queueExecutionMessageMock = vi.fn().mockImplementation(
  async (
    _apiBase: string,
    request: {
      conversationId: string;
      clientTurnId: string;
      message: string;
    },
  ) => ({
    outcome: 'queued',
    conversationId: request.conversationId,
    clientTurnId: request.clientTurnId,
    entry: {
      conversationId: request.conversationId,
      clientTurnId: request.clientTurnId,
      message: request.message,
      kind: 'follow-up',
      state: 'queued',
    },
  }),
);
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  getJson: vi.fn(),
  authenticatedFetch: vi.fn(),
  sendExecutionMessage: (...args: unknown[]) =>
    sendExecutionMessageMock(...args),
  queueExecutionMessage: (...args: unknown[]) =>
    queueExecutionMessageMock(...args),
  submitConversationSteer: (...args: unknown[]) =>
    submitConversationSteerMock(...args),
  readConversationInboxHead: (...args: unknown[]) =>
    readConversationInboxHeadMock(...args),
}));

const updateChatMock = vi.fn((sessionId: string, updates: unknown) => {
  activeChatsStore.updateChat(sessionId, updates as never);
});
const clearInputMock = vi.fn((sessionId: string) => {
  activeChatsStore.clearInput(sessionId);
});
const assignConversationIdMock = vi.fn(
  (sessionId: string, conversationId: string) => {
    activeChatsStore.assignConversationId(sessionId, conversationId);
  },
);
const addEphemeralMessageMock = vi.fn((sessionId: string, message: unknown) => {
  activeChatsStore.addEphemeralMessage(sessionId, message as never);
});
const clearEphemeralMessagesMock = vi.fn((sessionId: string) => {
  activeChatsStore.clearEphemeralMessages(sessionId);
});

vi.mock('../contexts/ActiveChatsContext', () => ({
  activeChatsStore: { getSnapshot: () => activeChatsStore.getSnapshot() },
  useActiveChatActions: () => ({
    updateChat: updateChatMock,
    clearInput: clearInputMock,
    assignConversationId: assignConversationIdMock,
    addEphemeralMessage: addEphemeralMessageMock,
    clearEphemeralMessages: clearEphemeralMessagesMock,
  }),
}));

vi.mock('../hooks/useStreamingMessage', () => ({
  useStreamingMessage: () => ({ clearStreamingMessage: vi.fn() }),
}));

const agentConnectionsMock = vi.fn(() => ({ data: [] as unknown[] }));
// #2144 slice 6: the hook reads `AppConfig.defaultApprovalMode` through
// ConfigContext, which reads this query.
const stationAppConfig = vi.hoisted(
  () => ({ current: undefined }) as { current: unknown },
);
const configQueryMock = vi.fn(() => ({
  data: stationAppConfig.current,
  error: null,
  dataUpdatedAt: 0,
  refetch: vi.fn(),
}));
const cooperativeStop = {
  outcome: 'cooperative' as const,
  threadId: 'server-thread-1',
  turnId: 'turn-1',
};
const interruptOrchestrationTurnMock = vi
  .fn()
  .mockResolvedValue(cooperativeStop);
const steerOrchestrationTurnMock = vi.fn();
// archive#1146: stable across renders so a test can assert WHICH query keys
// were invalidated. A fresh `vi.fn` per `useInvalidateQuery` call records
// nothing an assertion can reach.
const invalidateMock = vi.fn();
const runSkillMock = vi.fn().mockResolvedValue(undefined);
const readSkillDetailMock = vi.fn();
// #2310 review H1: the session-list cache the send path consults. Tests set
// what the cache holds; the default is an empty list.
const sessionCache = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
// What the agent catalog query holds, which a first send judges its
// expectedEngine precondition against.
let cachedAgentCatalog: unknown;
const queryClientMock = {
  getQueryState: sessionCache.getQueryState.bind(sessionCache),
  invalidateQueries: sessionCache.invalidateQueries.bind(sessionCache),
  getQueryData: (key: unknown[]) =>
    JSON.stringify(key) === JSON.stringify(['agents'])
      ? cachedAgentCatalog
      : sessionCache.getQueryData(key),
  // The Project new-chat defaults a composer already read.
  setQueryData: (key: unknown[], value: unknown) =>
    sessionCache.setQueryData(key, value),
};
// `isProvablyNotSent` is deliberately the REAL implementation, not a stub:
// it is the one derivation that decides whether a failed Stop reads "Stop
// failed" (the request provably never left this browser) or the honest
// indeterminate state, and a stub would let the hook pass while wired to
// nothing.
vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    conversationQueries: {
      inventory: () => ({ queryKey: ['conversation-inventory'] }),
    },
    orchestrationQueries: actual.orchestrationQueries,
    PROJECT_CHAT_DEFAULTS_QUERY_KEY_PREFIX:
      actual.PROJECT_CHAT_DEFAULTS_QUERY_KEY_PREFIX,
    projectChatDefaultsQueryKey: actual.projectChatDefaultsQueryKey,
    getProjectChatDefaults: (...args: unknown[]) =>
      getProjectChatDefaultsMock(...args),
    useEngineConnectionsQuery: () => agentConnectionsMock(),
    useConfigQuery: () => configQueryMock(),
    // The Agent-record link of the engine-connection chain; this fixture's
    // chats carry their own binding, so the catalog is empty here.
    useAgentsQuery: () => ({ data: cachedAgentCatalog ?? [], error: null }),
    useRunSkill: () => ({ mutateAsync: runSkillMock }),
    useSkillDetailReader: () => readSkillDetailMock,
    agentMcpPromptsQueryKey: actual.agentMcpPromptsQueryKey,
    useInvalidateQuery: () => invalidateMock,
    useQueryClient: () => queryClientMock,
    interruptOrchestrationTurn: (...args: unknown[]) =>
      interruptOrchestrationTurnMock(...args),
    steerOrchestrationTurn: (...args: unknown[]) =>
      steerOrchestrationTurnMock(...args),
    isProvablyNotSent: actual.isProvablyNotSent,
  };
});

const enqueueOutboundTurnMock = vi.fn().mockResolvedValue(undefined);
const discardOutboundTurnMock = vi.fn().mockResolvedValue(undefined);
vi.mock('../lib/outboundQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/outboundQueue')>();
  return {
    ...actual,
    outboundDispatch: {
      ...actual.outboundDispatch,
      enqueue: (...args: Parameters<typeof actual.outboundDispatch.enqueue>) =>
        outboundQueueMode.useActual
          ? actual.outboundDispatch.enqueue(...args)
          : enqueueOutboundTurnMock(...args),
      recordUnanswered: (
        ...args: Parameters<typeof actual.outboundDispatch.recordUnanswered>
      ) =>
        outboundQueueMode.useActual
          ? actual.outboundDispatch.recordUnanswered(...args)
          : enqueueOutboundTurnMock(...args),
      dismissUnconfirmed: (
        ...args: Parameters<typeof actual.outboundDispatch.dismissUnconfirmed>
      ) =>
        outboundQueueMode.useActual
          ? actual.outboundDispatch.dismissUnconfirmed(...args)
          : discardOutboundTurnMock(...args),
      discard: (...args: Parameters<typeof actual.outboundDispatch.discard>) =>
        outboundQueueMode.useActual
          ? actual.outboundDispatch.discard(...args)
          : discardOutboundTurnMock(...args),
    },
  };
});

import { shouldBindPanelProjectContext } from '../components/acp-connections/project-context-binding';
import {
  activeChatDurableId,
  hydrateActiveChats,
  isTurnInFlight,
  serializeActiveChats,
} from '../contexts/active-chats-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import {
  describeStopTurnOutcome,
  type StopTurnOutcome,
  type TakenComposerText,
  useCancelMessage,
  useSendMessage,
} from '../hooks/useActiveChatSessionMessaging';
import { useSlashCommandHandler } from '../hooks/useSlashCommandHandler';
import {
  _resetOutboundQueueStorage,
  _setOutboundQueueStorage,
  type OutboundDispatchClaim,
  outboundDispatch,
  type QueuedOutboundTurn,
} from '../lib/outboundQueue';
import type { FileAttachment } from '../types';

const sessionId = 'chat-session-1';

function successReceipt(conversationId = sessionId) {
  return {
    conversationId,
    sessionId: conversationId,
    providerTurnId: 'provider-turn-success',
    target: { kind: 'agent', id: 'codex' },
    resolution: {},
  };
}

function queuedReceipt(clientTurnId: string, message: string) {
  return {
    outcome: 'queued',
    conversationId: sessionId,
    clientTurnId,
    entry: {
      conversationId: sessionId,
      clientTurnId,
      kind: 'follow-up',
      state: 'queued',
      message,
      createdAt: '2026-12-02T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
    },
  } as const;
}

const stagedAttachment = {
  id: 'staged-file',
  name: 'notes.txt',
  type: 'text/plain',
  size: 2,
  data: 'data:text/plain;base64,aGk=',
};

const stagedSnapshot = {
  clientAttachmentId: 'staged-file',
  name: 'notes.txt',
  mimeType: 'text/plain',
  size: 2,
  state: 'complete' as const,
  progress: 1,
  delivery: 'staged' as const,
  stageId: 'stage-1',
  reference: {
    stageId: 'stage-1',
    clientAttachmentId: 'staged-file',
    source: 'current-composer' as const,
    kind: 'file' as const,
    name: 'notes.txt',
    mimeType: 'text/plain' as const,
    size: 2,
    digest: `sha256-${'a'.repeat(64)}` as const,
    expiresAt: '2030-01-01T00:00:00.000Z',
  },
};

describe('useSendMessage canonical ExecutionTarget path', () => {
  function enableSteerOutbox() {
    let entries: unknown;
    const storage = {
      getItem: async () => entries,
      setItem: async (_key: string, next: unknown) => {
        entries = next;
      },
      updateItem: async (
        _key: string,
        updater: (stored: unknown) => unknown,
      ) => {
        entries = updater(entries);
      },
    };
    _setOutboundQueueStorage(storage);
    return storage;
  }
  beforeEach(() => {
    accountPreferenceFixture.saving = false;
    accountPreferenceFixture.savingNonPickerPreferences = undefined;
    accountPreferenceFixture.requestScope = undefined;
    accountPreferenceFixture.saving = false;
    accountPreferenceFixture.whenSaved = undefined;
    authorityFixture.status = 'verified';
    accountPreferenceFixture.data.values.interactiveApprovalModes = {};
    vi.clearAllMocks();
    outboundQueueMode.useActual = false;
    cachedAgentCatalog = undefined;
    sessionCache.clear();
    sendExecutionMessageMock.mockResolvedValue(successReceipt());
    readConversationInboxHeadMock.mockResolvedValue('["thread",1]');
    steerOrchestrationTurnMock.mockReset();
    activeChatsStore.initChat(sessionId, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'New chat',
      projectSlug: 'station',
      agentConnectionId: 'connection-that-ui-must-not-route',
      provider: 'claude',
      model: 'gpt-5.6-codex',
      providerOptions: { reasoningEffort: 'high' },
      // A reconnect can update these reported fields before the user sends.
      // The picker-owned request must still win at the send seam.
      requestedModel: 'gpt-5.6-codex-requested',
      requestedProviderOptions: { reasoningEffort: 'low' },
    });
  });

  afterEach(() => {
    outboundQueueMode.useActual = false;
    _resetOutboundQueueStorage();
    activeChatsStore.removeChat(sessionId);
  });

  it.each(['pending', 'absent', 'changed Station'] as const)(
    'offers review only for a current pending private memory (%s)',
    async (mode) => {
      const apiBase = 'http://api.test';
      let current = true;
      accountPreferenceFixture.requestScope = {
        apiBase,
        authorityKey: 'owner',
        isCurrent: () => current,
      };
      activeChatsStore.updateChat(sessionId, { projectSlug: undefined });
      sendExecutionMessageMock.mockImplementationOnce(async () => {
        if (mode === 'changed Station') current = false;
        return {
          ...successReceipt(),
          ...(mode === 'absent' ? {} : { privateMemory: 'pending-review' }),
        };
      });
      const { result } = renderHook(() => useSendMessage(apiBase));
      await act(async () => {
        expect(
          await result.current(
            sessionId,
            'codex',
            undefined,
            'Remember: release day = Friday',
          ),
        ).toBe(true);
      });
      expect(sendExecutionMessageMock).toHaveBeenCalledOnce();
      const keys = invalidateMock.mock.calls
        .map(([key]) => key)
        .filter(([kind]) => kind === 'memory');
      if (mode !== 'pending') {
        expect(memoryNotice.showToast).not.toHaveBeenCalled();
        expect(keys).toEqual([]);
        return;
      }
      expect(keys).toEqual(
        ['queue', 'recall', 'proposals'].map((key) => [
          'memory',
          key,
          apiBase,
          'owner',
        ]),
      );
      expect(memoryNotice.showToast).toHaveBeenCalledExactlyOnceWith(
        'Ready for review in Your knowledge.',
        undefined,
        expect.any(Number),
        [
          expect.objectContaining({
            label: 'Review',
            onClick: expect.any(Function),
          }),
        ],
      );
      const open = memoryNotice.showToast.mock.calls[0]![3][0].onClick;
      open();
      expect(memoryNotice.navigate).toHaveBeenCalledExactlyOnceWith(
        '/settings',
        { view: 'knowledge' },
      );
      current = false;
      open();
      expect(memoryNotice.navigate).toHaveBeenCalledOnce();
    },
  );

  it.each(['allowed', 'refused', 'changed Station'] as const)(
    'requires a %s Autopilot grant for the exact conversation before its first send',
    async (outcome) => {
      const scope = {
        apiBase: 'http://api.test',
        authorityKey: 'owner-pairing',
        isCurrent: () => true,
      };
      const stationKey = JSON.stringify([scope.apiBase, scope.authorityKey]);
      accountPreferenceFixture.requestScope = scope;
      activeChatsStore.updateChat(sessionId, {
        startAutopilot: {
          stationKey:
            outcome === 'changed Station' ? 'old-pairing' : stationKey,
          seconds: 14_400,
        },
      });
      vi.mocked(getJson)
        .mockReset()
        .mockResolvedValueOnce(Response.json({ success: true, data: [] }));
      vi.mocked(authenticatedFetch)
        .mockReset()
        .mockResolvedValueOnce(
          outcome === 'refused'
            ? Response.json({ error: 'Autopilot is managed.' }, { status: 403 })
            : Response.json({ success: true }, { status: 201 }),
        );
      const { result } = renderHook(() => useSendMessage(scope.apiBase));

      await act(async () => {
        await result.current(sessionId, 'codex', undefined, 'hello');
      });

      if (outcome === 'changed Station') {
        expect(vi.mocked(authenticatedFetch)).not.toHaveBeenCalled();
        expect(sendExecutionMessageMock).not.toHaveBeenCalled();
        return;
      }
      const request = vi.mocked(authenticatedFetch).mock.calls[0];
      expect(request?.[0]).toBe(`${scope.apiBase}/config/autopilot-grants`);
      expect(JSON.parse(String(request?.[1]?.body))).toEqual({
        scope: { kind: 'conversation-tree', rootConversationId: sessionId },
        expiry: { kind: 'duration', seconds: 14_400 },
      });
      if (outcome === 'refused') {
        expect(sendExecutionMessageMock).not.toHaveBeenCalled();
        expect(
          activeChatsStore.getSnapshot()[sessionId]?.startAutopilot?.seconds,
        ).toBe(14_400);
        return;
      }
      expect(sendExecutionMessageMock.mock.calls[0]?.[1].conversationId).toBe(
        sessionId,
      );
      expect(
        vi.mocked(authenticatedFetch).mock.invocationCallOrder[0],
      ).toBeLessThan(sendExecutionMessageMock.mock.invocationCallOrder[0]!);
    },
  );

  const authoredAgent = {
    slug: 'codex',
    name: 'Codex',
    commands: {
      review: {
        name: 'review',
        prompt: 'A={{topic}} again={{topic}} env={{env}} optional={{note}}',
        params: [
          { name: 'topic', required: true },
          { name: 'env', default: 'staging' },
          { name: 'note' },
        ],
      },
      ping: { name: 'ping', prompt: 'Ping the target' },
    },
  };

  async function sendSlashMessage(input: string) {
    const { result } = renderHook(
      () => {
        const handleSlashCommand = useSlashCommandHandler();
        return useSendMessage(
          'http://api.test',
          undefined,
          undefined,
          (id, command) =>
            handleSlashCommand(id, command, {
              autocomplete: {
                openModel: () => {},
                openNewChat: () => {},
                closeCommand: () => {},
                closeAll: () => {},
              },
            }),
        );
      },
      {
        wrapper: ({ children }) =>
          createElement(
            QueryClientProvider,
            { client: sessionCache },
            children,
          ),
      },
    );
    await act(async () => {
      await result.current(sessionId, 'codex', undefined, input);
    });
  }

  describe('a first send while a preference save is still going (CH-06)', () => {
    let rerender: () => void = () => {};
    async function sendFirst(options?: { outsideAct?: boolean }) {
      // A chat that has not started yet: no conversation, no session.
      activeChatsStore.updateChat(sessionId, {
        conversationId: undefined,
        orchestrationSessionStarted: false,
      });
      const rendered = renderHook(
        () => useSendMessage('http://api.test', undefined, undefined),
        {
          wrapper: ({ children }) =>
            createElement(
              QueryClientProvider,
              { client: sessionCache },
              children,
            ),
        },
      );
      rerender = () => act(() => rendered.rerender());
      let sent: unknown;
      // A render that happens while the send waits cannot flush inside an
      // outer act, so a test of a settled save sends outside of it.
      if (options?.outsideAct) {
        return rendered.result.current(sessionId, 'codex', undefined, 'hello');
      }
      await act(async () => {
        sent = await rendered.result.current(
          sessionId,
          'codex',
          undefined,
          'hello',
        );
      });
      return sent;
    }

    it('starts from the preferences the save settled on, not the ones it was pressed with', async () => {
      accountPreferenceFixture.requestScope = {
        apiBase: 'http://api.test',
        authorityKey: 'person-a',
        isCurrent: () => true,
      };
      accountPreferenceFixture.data.values.interactiveApprovalModes = {
        codex: 'ask',
      };
      cachedAgentCatalog = {
        agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
      };
      activeChatsStore.updateChat(sessionId, { projectSlug: undefined });
      accountPreferenceFixture.saving = true;
      // The save the person made is what settles: the approval default goes
      // from Ask to Never while Start waits.
      accountPreferenceFixture.whenSaved = vi.fn(async () => {
        accountPreferenceFixture.data.values.interactiveApprovalModes = {
          codex: 'never',
        };
        accountPreferenceFixture.saving = false;
        rerender();
        return true;
      });
      try {
        await sendFirst({ outsideAct: true });
        const body = sendExecutionMessageMock.mock.calls[0]?.[1];
        expect(body).toMatchObject({ setApprovalMode: 'never' });
      } finally {
        accountPreferenceFixture.data.values.interactiveApprovalModes = {};
      }
    });

    it('waits for the save, then starts the chat with the prompt', async () => {
      accountPreferenceFixture.saving = true;
      accountPreferenceFixture.whenSaved = vi.fn(async () => true);
      await sendFirst();
      expect(accountPreferenceFixture.whenSaved).toHaveBeenCalledTimes(1);
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    });

    it('keeps the prompt unsent, and says why, when the save does not settle in time', async () => {
      accountPreferenceFixture.saving = true;
      accountPreferenceFixture.whenSaved = vi.fn(async () => false);
      expect(await sendFirst()).toBe(false);
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    });

    it('does not wait when nothing is saving', async () => {
      accountPreferenceFixture.whenSaved = vi.fn(async () => true);
      await sendFirst();
      expect(accountPreferenceFixture.whenSaved).not.toHaveBeenCalled();
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    [
      '/review "release notes"',
      'A=release notes again=release notes env=staging optional=',
    ],
    ['/review audit "" ""', 'A=audit again=audit env=staging optional='],
    ['/review audit prod " "', 'A=audit again=audit env=prod optional= '],
    ['/ping', 'Ping the target'],
  ])(
    'sends the authored expansion of %s through the normal sender',
    async (input, message) => {
      cachedAgentCatalog = [authoredAgent];
      await sendSlashMessage(input);
      expect(sendExecutionMessageMock).toHaveBeenCalledExactlyOnceWith(
        'http://api.test',
        expect.objectContaining({ message }),
        expect.anything(),
      );
      expect(runSkillMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['/review', '/review needs: a value for “topic”.'],
    ['/review ""', '/review needs: a value for “topic”.'],
    ['/review " "', '/review needs: a value for “topic”.'],
    [
      '/review release notes prod extra',
      '/review takes at most 3 values; put quotes around one with spaces.',
    ],
    ['/ping surplus', '/ping takes no values.'],
  ])('refuses %s without sending or counting a run', async (input, reason) => {
    cachedAgentCatalog = [authoredAgent];
    await sendSlashMessage(input);
    expect(updateChatMock).toHaveBeenCalledWith(sessionId, {
      commandNotice: {
        line: input,
        text: `Nothing was sent. ${reason}`,
        attempt: 1,
      },
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(runSkillMock).not.toHaveBeenCalled();
  });

  it.each(['authored', 'skill'])(
    'preserves literal argument bytes through the %s send path',
    async (owner) => {
      const literal = "literal $$ $& $` $' \\path {{env}}";
      const quoted = '"' + literal.replaceAll('\\', '\\\\') + '"';
      if (owner === 'authored') {
        cachedAgentCatalog = [authoredAgent];
      } else {
        sessionCache.setQueryData(
          ['skills', 'local'],
          [
            {
              name: 'review',
              installed: true,
              command: { enabled: true, global: true },
            },
          ],
        );
        readSkillDetailMock.mockResolvedValue({
          name: 'review',
          variables: [{ name: 'topic' }, { name: 'env', default: 'staging' }],
          body: 'A={{topic}} again={{topic}} env={{env}} optional=',
        });
      }
      await sendSlashMessage('/review ' + quoted);
      expect(sendExecutionMessageMock).toHaveBeenCalledExactlyOnceWith(
        'http://api.test',
        expect.objectContaining({
          message:
            'A=' + literal + ' again=' + literal + ' env=staging optional=',
        }),
        expect.anything(),
      );
      expect(runSkillMock).toHaveBeenCalledTimes(owner === 'skill' ? 1 : 0);
    },
  );

  it.each([
    ['/plan "unterminated', '/plan "unterminated'],
    // The agent has a /review of its own; this names the engine's.
    ['/engine:review "unterminated', '/review "unterminated'],
  ])(
    'forwards an ACP engine’s own command %s as typed, before any argument validation',
    async (typed, message) => {
      cachedAgentCatalog = [{ ...authoredAgent, engineConnectionType: 'acp' }];
      await sendSlashMessage(typed);
      expect(sendExecutionMessageMock).toHaveBeenCalledExactlyOnceWith(
        'http://api.test',
        expect.objectContaining({ message }),
        expect.anything(),
      );
      expect(runSkillMock).not.toHaveBeenCalled();
    },
  );

  it('refuses the ordinary local send path for an invalid saved remote destination', async () => {
    activeChatsStore.updateChat(sessionId, { peerChatInvalid: true });
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useSendMessage('http://api.test', undefined, onError),
    );
    await act(async () => {
      expect(
        await result.current(sessionId, 'codex', undefined, 'Run here'),
      ).toBe(false);
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Reconnect to the Station that owns this conversation before sending.',
      }),
    );
  });

  it('does not enqueue rendered MCP prompt text without its origin after an unanswered send', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );
    const handler = vi.fn().mockResolvedValue({
      text: 'mail content',
      mcpPromptOrigin: {
        serverId: 'mail',
        name: 'summarize',
        receipt: 'opaque',
      },
    });
    const { result } = renderHook(() =>
      useSendMessage('http://api.test', undefined, undefined, handler),
    );
    await act(async () => {
      await result.current(sessionId, 'codex', undefined, '/mail:summarize');
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        message: 'mail content',
        mcpPromptOrigin: {
          serverId: 'mail',
          name: 'summarize',
          receipt: 'opaque',
        },
      }),
      expect.anything(),
    );
    expect(enqueueOutboundTurnMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId]?.error).toContain(
      'not confirmed',
    );
  });

  it('keeps an MCP slash prompt in the composer while a turn is busy', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      input: '/mail:summarize',
    });
    const handler = vi.fn();
    const { result } = renderHook(() =>
      useSendMessage('http://api.test', undefined, undefined, handler),
    );
    await act(async () => {
      await result.current(sessionId, 'codex', undefined, '/mail:summarize');
    });
    expect(handler).not.toHaveBeenCalled();
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      input: '/mail:summarize',
      queuedMessages: [],
    });
  });

  it.each([false, true])(
    'preserves a newly started turn while a slash command prepares (MCP: %s)',
    async (mcpPrompt) => {
      enableSteerOutbox();
      const command = mcpPrompt ? '/mail:summarize' : '/review';
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        conversationId: sessionId,
        input: command,
      });
      let releasePreparation!: () => void;
      const preparation = new Promise<void>((resolve) => {
        releasePreparation = resolve;
      });
      const handler = vi.fn(async () => {
        await preparation;
        return mcpPrompt
          ? {
              text: 'Prepared instructions',
              mcpPromptOrigin: {
                serverId: 'mail',
                name: 'summarize',
                receipt: 'opaque',
              },
            }
          : 'Prepared instructions';
      });
      const admission = vi.fn();
      const { result } = renderHook(() =>
        useSendMessage('http://api.test', undefined, undefined, handler),
      );
      let sending!: Promise<unknown>;
      act(() => {
        sending = result.current(
          sessionId,
          'codex',
          sessionId,
          command,
          undefined,
          undefined,
          'prepared-follow-up',
          { preserveComposer: true, queueOnBusy: true, onAdmission: admission },
        );
      });
      onTestFinished(async () => {
        releasePreparation();
        await sending;
      });
      await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
      const activeController = new AbortController();
      const activeTurn = {
        status: 'sending' as const,
        openTurnId: 'new-active-turn',
        orchestrationTurnOpen: true,
        pendingClientTurnId: 'new-active-send',
        sendAwaitingTurnStart: true,
        abortController: activeController,
        streamingMessage: {
          role: 'assistant' as const,
          content: 'New active answer',
        },
      };
      act(() => activeChatsStore.updateChat(sessionId, activeTurn));
      await act(async () => {
        releasePreparation();
        await sending;
      });
      expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
        ...activeTurn,
        input: command,
      });
      expect(activeController.signal.aborted).toBe(false);
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      if (mcpPrompt) {
        expect(queueExecutionMessageMock).not.toHaveBeenCalled();
        expect(admission).toHaveBeenCalledWith('not-invoked');
        expect(
          activeChatsStore.getSnapshot()[sessionId].ephemeralMessages,
        ).toContainEqual(
          expect.objectContaining({
            content:
              'A turn started while preparing this message. Send it after that turn finishes.',
          }),
        );
      } else {
        expect(queueExecutionMessageMock).toHaveBeenCalledExactlyOnceWith(
          'http://api.test',
          expect.objectContaining({
            clientTurnId: 'prepared-follow-up',
            message: 'Prepared instructions',
          }),
          expect.anything(),
        );
        expect(admission).toHaveBeenCalledWith('accepted');
      }
    },
  );

  it('preserves a completed answer when an already queued slash command finishes preparation', async () => {
    enableSteerOutbox();
    const { handleTurnCompletedEvent } = await import(
      '../hooks/orchestration/turnHandlers'
    );
    activeChatsStore.updateChat(sessionId, {
      conversationId: sessionId,
      status: 'sending',
      orchestrationStatus: 'running',
      orchestrationTurnOpen: true,
      openTurnId: 'prior-turn',
      input: '/review',
    });
    let releasePreparation!: () => void;
    const preparation = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    const handler = vi.fn(async () => {
      await preparation;
      return 'Prepared review';
    });
    const { result } = renderHook(() =>
      useSendMessage('http://api.test', undefined, undefined, handler),
    );
    let sending!: Promise<unknown>;
    act(() => {
      sending = result.current(
        sessionId,
        'claude',
        sessionId,
        '/review',
        undefined,
        undefined,
        'prepared-review',
        { preserveComposer: true, queueOnBusy: true },
      );
    });
    onTestFinished(async () => {
      releasePreparation();
      await sending;
    });
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    act(() =>
      handleTurnCompletedEvent('http://api.test', {
        eventId: 'completed-during-preparation',
        method: 'turn.completed',
        provider: 'claude',
        threadId: sessionId,
        turnId: 'prior-turn',
        outputText: 'Completed while preparing',
        createdAt: '2026-12-02T00:00:02Z',
      }),
    );
    const completedAnswer = expect.objectContaining({
      role: 'assistant',
      content: 'Completed while preparing',
      turnId: 'prior-turn',
    });
    expect(activeChatsStore.getSnapshot()[sessionId].messages).toContainEqual(
      completedAnswer,
    );
    await act(async () => {
      releasePreparation();
      await sending;
    });
    expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'idle',
      input: '/review',
    });
    expect(activeChatsStore.getSnapshot()[sessionId].messages).toContainEqual(
      completedAnswer,
    );
  });

  it('keeps shaping instructions across a clarification and reload, then stops when mode is removed', async () => {
    activeChatsStore.updateChat(sessionId, { taskShaping: true });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'Help shape installer progress',
      );
    });
    const saved = hydrateActiveChats(
      serializeActiveChats(activeChatsStore.getSnapshot()),
    );
    expect(saved[sessionId].taskShaping).toBe(true);
    activeChatsStore.updateChat(sessionId, {
      ...saved[sessionId],
      status: 'idle',
      orchestrationTurnOpen: false,
    });
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'Show counts for each step',
      );
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
    for (const [, request] of sendExecutionMessageMock.mock.calls)
      expect(request.ambientContext).toContain('station-task-proposal');
    expect(sendExecutionMessageMock.mock.calls[1][1].message).toBe(
      'Show counts for each step',
    );
    activeChatsStore.updateChat(sessionId, {
      taskShaping: false,
      status: 'idle',
      orchestrationTurnOpen: false,
    });
    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'Continue chatting');
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(3);
    expect(
      sendExecutionMessageMock.mock.calls[2][1].ambientContext,
    ).toBeUndefined();
  });
  it.each(['replaced', 'removed', 'roles'] as const)(
    'refuses a captured start after a %s change to the complete draft before dispatch',
    async (change) => {
      const definition: SkillExperienceDefinitionV1 = JSON.parse(
        readFileSync(
          new NodeURL(
            '../../../examples/visual-skill-experience/io.kontourai.station/experiences/stress-test-idea.json',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      definition.inputs.push({
        id: 'evidence',
        kind: 'attachments',
        label: 'Evidence',
        required: true,
        maxCount: 1,
        provenance: {
          origin: 'station-added',
          explanation: 'Explicit composer assignment.',
        },
      });
      const submitted = {
        attachmentAssignments: { evidence: ['first'] },
        namespace: 'authority-1',
        apiBase: 'http://api.test',
        definition,
        start: {
          identity: {
            pluginId: 'example',
            pluginVersion: '1.0.0',
            experienceId: definition.id,
            incarnation: 'installed-1',
            materialization: 'materialization-1',
            contentDigest: 'digest-1',
            definitionDigest: 'definition-1',
          },
          inputs: { idea: 'Submitted before expansion' },
        },
      };
      activeChatsStore.updateChat(sessionId, {
        skillExperienceDraft: submitted,
        attachmentStages: ['first', 'second'].map((id) => ({
          ...stagedSnapshot,
          clientAttachmentId: id,
          stageId: `stage-${id}`,
          reference: {
            ...stagedSnapshot.reference,
            clientAttachmentId: id,
            stageId: `stage-${id}`,
          },
        })),
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      const captured = {
        skillExperienceDraft: submitted,
        experienceRequestScope: {
          apiBase: 'http://api.test',
          authorityKey: 'authority-1',
          isCurrent: () => true,
        },
      };
      const replacement = {
        ...submitted,
        start:
          change === 'roles'
            ? submitted.start
            : { ...submitted.start, inputs: { idea: 'Newer unsent input' } },
        attachmentAssignments:
          change === 'roles'
            ? { evidence: ['second'] }
            : submitted.attachmentAssignments,
      };
      activeChatsStore.updateChat(sessionId, {
        skillExperienceDraft: change === 'removed' ? undefined : replacement,
      });
      await act(async () => {
        expect(
          await result.current(
            sessionId,
            'codex',
            undefined,
            'Start',
            undefined,
            undefined,
            undefined,
            captured,
          ),
        ).toBe(false);
      });
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      expect(
        activeChatsStore.getSnapshot()[sessionId].skillExperienceDraft,
      ).toEqual(change === 'removed' ? undefined : replacement);
      expect(
        activeChatsStore.getSnapshot()[sessionId].ephemeralMessages?.at(-1)
          ?.content,
      ).toMatch(/changed while preparing/);
    },
  );

  it('dispatches actual form role choices in canonical staged-file order while preserving unassigned files', async () => {
    const definition: SkillExperienceDefinitionV1 = JSON.parse(
      readFileSync(
        new NodeURL(
          '../../../examples/visual-skill-experience/io.kontourai.station/experiences/stress-test-idea.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    definition.inputs.push(
      ...(['evidence', 'reference'] as const).map((id) => ({
        id,
        kind: 'attachments' as const,
        label: id === 'evidence' ? 'Evidence' : 'Reference',
        required: true,
        maxCount: 1,
        provenance: {
          origin: 'station-added' as const,
          explanation: 'Explicit role selection.',
        },
      })),
    );
    const stages = ['first', 'second', 'unassigned'].map((id) => ({
      ...stagedSnapshot,
      clientAttachmentId: id,
      name: `${id}.txt`,
      stageId: `stage-${id}`,
      reference: {
        ...stagedSnapshot.reference,
        stageId: `stage-${id}`,
        clientAttachmentId: id,
        name: `${id}.txt`,
      },
    }));
    const draft = {
      namespace: 'authority-1',
      apiBase: 'http://api.test',
      definition,
      start: {
        identity: {
          pluginId: 'example',
          pluginVersion: '1.0.0',
          experienceId: definition.id,
          incarnation: 'installed-1',
          materialization: 'materialization-1',
          contentDigest: 'digest-1',
          definitionDigest: 'definition-1',
        },
        inputs: { idea: 'My idea' },
      },
    };
    activeChatsStore.updateChat(sessionId, {
      skillExperienceDraft: draft,
      attachmentStages: stages,
    });
    let caller: Promise<unknown> | undefined;
    function ComposerRoleForm() {
      const send = useSendMessage('http://api.test');
      const [assignments, setAssignments] = useState<Record<string, string[]>>(
        {},
      );
      return createElement(
        'div',
        {},
        createElement(SkillExperienceForm, {
          definition,
          values: draft.start.inputs,
          onChange: () => {},
          attachmentChoices: stages.map((stage) => ({
            id: stage.clientAttachmentId,
            name: stage.name,
          })),
          attachmentAssignments: assignments,
          onAttachmentsChange: (next) => {
            setAssignments(next);
            activeChatsStore.updateChat(sessionId, {
              skillExperienceDraft: {
                ...draft,
                attachmentAssignments: next,
              },
            });
          },
        }),
        createElement(
          'button',
          {
            type: 'button',
            onClick: () => {
              const current =
                activeChatsStore.getSnapshot()[sessionId].skillExperienceDraft;
              caller = send(
                sessionId,
                'codex',
                undefined,
                'Start',
                undefined,
                undefined,
                undefined,
                {
                  skillExperienceDraft: current,
                  experienceRequestScope: {
                    apiBase: 'http://api.test',
                    authorityKey: 'authority-1',
                    isCurrent: () => true,
                  },
                },
              );
            },
          },
          'Send assigned skill',
        ),
      );
    }
    const mounted = render(createElement(ComposerRoleForm));
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Send assigned skill' }),
      );
      await caller;
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Evidence: second.txt' }),
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Reference: first.txt' }),
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Send assigned skill' }),
      );
      await caller;
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(sendExecutionMessageMock.mock.calls[0][1]).toMatchObject({
      attachmentRefs: stages.map((stage) => stage.reference),
      skillExperience: { attachmentInputs: { evidence: [1], reference: [0] } },
    });
    expect(
      activeChatsStore.getSnapshot()[sessionId].skillExperienceDraft,
    ).toBeUndefined();
    mounted.unmount();
  });

  it('retains the source intent through refusal and clears it only after foreground acceptance', async () => {
    const definition: SkillExperienceDefinitionV1 = JSON.parse(
      readFileSync(
        new NodeURL(
          '../../../examples/visual-skill-experience/io.kontourai.station/experiences/stress-test-idea.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    const draft = {
      namespace: 'authority-1',
      apiBase: 'http://api.test',
      definition,
      start: {
        identity: {
          pluginId: 'example',
          pluginVersion: '1.0.0',
          experienceId: definition.id,
          incarnation: 'installed-1',
          materialization: 'materialization-1',
          contentDigest: 'digest-1',
          definitionDigest: 'definition-1',
        },
        inputs: { idea: 'My edited idea' },
      },
    };
    activeChatsStore.updateChat(sessionId, { skillExperienceDraft: draft });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    const scope = {
      apiBase: 'http://api.test',
      authorityKey: 'authority-1',
      isCurrent: () => true,
    };
    await act(async () => {
      expect(await result.current(sessionId, 'codex', undefined, 'Start')).toBe(
        false,
      );
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(
      activeChatsStore.getSnapshot()[sessionId].skillExperienceDraft,
    ).toEqual(draft);
    activeChatsStore.updateChat(sessionId, { status: 'sending' });
    await act(async () => {
      expect(
        await result.current(
          sessionId,
          'codex',
          undefined,
          'Start',
          undefined,
          undefined,
          undefined,
          { skillExperienceDraft: draft, experienceRequestScope: scope },
        ),
      ).toBe(false);
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    activeChatsStore.updateChat(sessionId, { status: 'idle' });
    sendExecutionMessageMock.mockRejectedValueOnce(new Error('Source changed'));
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'Start',
        undefined,
        undefined,
        undefined,
        { skillExperienceDraft: draft, experienceRequestScope: scope },
      );
    });
    expect(
      activeChatsStore.getSnapshot()[sessionId].skillExperienceDraft,
    ).toEqual(draft);
    activeChatsStore.updateChat(sessionId, { status: 'idle' });
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'Start',
        undefined,
        undefined,
        undefined,
        { skillExperienceDraft: draft, experienceRequestScope: scope },
      );
    });
    expect(
      sendExecutionMessageMock.mock.calls.at(-1)?.[1].skillExperience,
    ).toEqual(draft.start);
    expect(
      activeChatsStore.getSnapshot()[sessionId].skillExperienceDraft,
    ).toBeUndefined();
    expect(
      activeChatsStore.getSnapshot()[sessionId].skillExperienceActive,
    ).toBe(true);
  });

  it('leaves a project environment unresolved while sending Agent + model/workspace', async () => {
    const attachment = {
      id: 'screen-1',
      name: 'screen.png',
      type: 'image/png',
      size: 3,
      data: 'data:image/png;base64,YWJj',
      preview: 'data:image/png;base64,YWJj',
    };
    activeChatsStore.updateChat(sessionId, {
      attachmentStages: [
        {
          clientAttachmentId: attachment.id,
          name: attachment.name,
          mimeType: 'image/png',
          size: attachment.size,
          state: 'complete',
          progress: 1,
          delivery: 'legacy-inline',
        },
      ],
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'Inspect this',
        [attachment],
        '[Timezone: America/Denver]',
      );
    });

    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    const input = sendExecutionMessageMock.mock.calls[0][1];
    expect(input).toMatchObject({
      target: {
        agent: 'codex',
        model: {
          override: 'gpt-5.6-codex-requested',
          options: { reasoningEffort: 'low' },
        },
        workspace: { kind: 'project', projectSlug: 'station' },
      },
      message: 'Inspect this',
      conversationId: sessionId,
      attachments: [
        {
          kind: 'image',
          name: 'screen.png',
          mimeType: 'image/png',
          size: 3,
          dataUrl: 'data:image/png;base64,YWJj',
        },
      ],
      ambientContext: '[Timezone: America/Denver]',
    });
    expect(input.target).not.toHaveProperty('environment');
    expect(input.clientTurnId).toEqual(expect.any(String));
    expect(sendExecutionMessageMock.mock.calls[0][0]).toBe('http://api.test');
    expect(sendExecutionMessageMock.mock.calls[0][2].signal).toBeInstanceOf(
      AbortSignal,
    );
    expect(JSON.stringify(input.target)).not.toMatch(
      /provider|connection|engine|apiBase|transport|credential/i,
    );
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'sending',
      orchestrationSessionStarted: true,
    });
  });

  // The owner saw this on Android: right after sending a picture, while the
  // reply streamed, the user's own bubble showed a blank chip that could not
  // be opened, and only a reload (which brings the server's blobRef) fixed
  // it. The bubble here is the one the real send path wrote to the store.
  it('the bubble a picture send writes previews and opens that picture before any reload', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const attachment = {
      id: 'screen-live',
      name: 'screen.png',
      type: 'image/png',
      size: 8,
      data: png,
      preview: png,
    };
    activeChatsStore.updateChat(sessionId, {
      attachmentStages: [
        {
          clientAttachmentId: attachment.id,
          name: attachment.name,
          mimeType: 'image/png',
          size: attachment.size,
          state: 'complete',
          progress: 1,
          delivery: 'legacy-inline',
        },
      ],
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'Look at this', [
        attachment,
      ]);
    });
    const storedBubble = () =>
      activeChatsStore
        .getSnapshot()
        [sessionId].messages?.find((message) => message.role === 'user');
    expect(storedBubble()).toBeDefined();

    const [{ MessageBubble }, { PreviewProvider }, { handleTurnStartedEvent }] =
      await Promise.all([
        import('../components/chat/MessageBubble'),
        import('../contexts/PreviewContext'),
        import('../hooks/orchestration/turnHandlers'),
      ]);
    const renderBubble = () =>
      render(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(
            PreviewProvider,
            null,
            createElement(MessageBubble, {
              msg: storedBubble()!,
              idx: 0,
              activeSession: {
                id: sessionId,
                agentSlug: 'codex',
                agentName: 'Codex',
                messageCount: 1,
              },
              agents: [],
              chatFontSize: 14,
              showReasoning: false,
              onCopy: () => {},
            }),
          ),
        ),
      );

    const live = renderBubble();
    const chip = screen.getByRole('button', { name: 'Preview screen.png' });
    expect(screen.getByAltText('screen.png').getAttribute('src')).toBe(png);
    fireEvent.click(chip);
    const dialog = await screen.findByRole('dialog', { name: 'Preview' });
    expect(dialog.textContent).toContain('screen.png');
    live.unmount();

    // The turn starts and records the attachment by reference. The stored
    // bubble must let go of its multi-megabyte bytes, and its chip must still
    // be the picture — from the bytes this client sent, not a refetch.
    const { createObjectURL, revokeObjectURL } = URL;
    Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:sent-picture'),
      revokeObjectURL: vi.fn(),
    });
    onTestFinished(() => {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
      resetAttachmentObjectUrls();
    });
    const { clientTurnId } = sendExecutionMessageMock.mock.calls[0][1];
    act(() => {
      handleTurnStartedEvent({
        eventId: 'started-picture',
        method: 'turn.started',
        provider: 'codex',
        threadId: sessionId,
        turnId: 'turn-picture',
        createdAt: '2026-09-12T00:00:00Z',
        prompt: 'Look at this',
        clientTurnId,
        attachments: [
          {
            kind: 'image',
            name: 'screen.png',
            mimeType: 'image/png',
            size: 8,
            blobRef: `sha256-${'d'.repeat(64)}`,
          },
        ],
      });
    });
    expect(storedBubble()?.turnId).toBe('turn-picture');
    expect(JSON.stringify(storedBubble())).not.toContain('data:');
    renderBubble();
    expect(
      screen.getByRole('button', { name: 'Preview screen.png' }),
    ).toBeTruthy();
    expect(screen.getByAltText('screen.png').getAttribute('src')).toBe(
      'blob:sent-picture',
    );
  });

  // A send the client refuses before any request (an attachment that never
  // completed staging) reached no Station: it must leave no user bubble, and
  // the message returns to the composer.
  it('a send refused before it reaches Station leaves no user bubble', async () => {
    const attachment = {
      id: 'unstaged-1',
      name: 'screen.png',
      type: 'image/png',
      size: 3,
      data: 'data:image/png;base64,YWJj',
    };
    const before = activeChatsStore.getSnapshot()[sessionId]?.messages ?? [];
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'Inspect this', [
        attachment,
      ]);
    });

    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    const chat = activeChatsStore.getSnapshot()[sessionId];
    expect(chat?.messages ?? []).toEqual(before);
    expect(chat?.input).toBe('Inspect this');
    expect(chat?.attachments).toEqual([attachment]);
    expect(chat?.error).toBe(
      'Attachments must complete supervised staging before Send.',
    );
  });

  it('omits every model override after the picker explicitly requests the default', async () => {
    activeChatsStore.updateChat(sessionId, {
      requestedModel: null,
      requestedModelSource: 'agent default',
      requestedProviderOptions: undefined,
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'use default');
    });

    expect(sendExecutionMessageMock.mock.calls[0][1].target).not.toHaveProperty(
      'model',
    );
  });

  /**
   * #2436: the server resolves the defaults (the Agent's, then this
   * Station's) at a session start, so the send path puts none on the wire,
   * whatever the chat's liveness. The only posture a send carries is a pick
   * the server has not received yet, as its own compare-and-set command.
   */
  describe('approval posture on the wire', () => {
    beforeEach(() => {
      activeChatsStore.updateChat(sessionId, {
        agentConnectionId: 'claude',
        executionMode: 'external',
        requestedProviderOptions: undefined,
        providerOptions: {},
      });
      stationAppConfig.current = { defaultApprovalMode: 'never' };
    });

    afterEach(() => {
      stationAppConfig.current = undefined;
    });

    async function bodyAfterSend() {
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'codex', undefined, 'go');
      });
      return sendExecutionMessageMock.mock.calls.at(-1)![1];
    }

    it.each([
      ['a chat starting its session', {}],
      [
        'a session that exited',
        {
          orchestrationSessionStarted: false,
          orchestrationStatus: 'exited',
          currentSessionId: 'dead-session-1',
        },
      ],
      [
        'a live session',
        {
          orchestrationSessionStarted: true,
          orchestrationStatus: 'running',
          currentSessionId: 'live-session-1',
        },
      ],
    ])('sends no default for %s', async (_label, state) => {
      activeChatsStore.updateChat(sessionId, state);
      const body = await bodyAfterSend();
      expect(body.target.model?.options ?? {}).not.toHaveProperty(
        'approvalMode',
      );
      expect(body).not.toHaveProperty('setApprovalMode');
    });

    it('sends the chosen model while the picker history is saving', async () => {
      accountPreferenceFixture.saving = true;
      accountPreferenceFixture.savingNonPickerPreferences = false;
      const body = await bodyAfterSend();
      expect(body.target.model?.override).toBe('gpt-5.6-codex-requested');
    });

    it('holds the first send while personal approval defaults are saving', async () => {
      accountPreferenceFixture.saving = true;
      accountPreferenceFixture.savingNonPickerPreferences = true;
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        expect(await result.current(sessionId, 'codex', undefined, 'go')).toBe(
          false,
        );
      });
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    });

    it('sends a saved personal default as a hint on the first interactive send only, never as a pick', async () => {
      const requestScope = {
        apiBase: 'http://api.test',
        authorityKey: 'person-a',
        isCurrent: () => true,
      };
      accountPreferenceFixture.requestScope = requestScope;
      accountPreferenceFixture.data.values.interactiveApprovalModes = {
        codex: 'never',
      };
      cachedAgentCatalog = {
        agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
      };
      try {
        const body = await bodyAfterSend();
        // The server decides whether it applies (below the Agent's and the
        // Project's defaults); nothing here waits to find out.
        expect(body).toMatchObject({ personalApprovalDefault: 'never' });
        expect(body).not.toHaveProperty('setApprovalMode');
        expect(getProjectChatDefaultsMock).not.toHaveBeenCalled();
        expect(sendExecutionMessageMock.mock.calls[0][2].requestScope).toBe(
          requestScope,
        );
        activeChatsStore.updateChat(sessionId, {
          orchestrationSessionStarted: true,
          status: 'idle',
          orchestrationStatus: 'idle',
        });
        const later = await bodyAfterSend();
        expect(later).not.toHaveProperty('personalApprovalDefault');
        expect(later).not.toHaveProperty('setApprovalMode');
      } finally {
        accountPreferenceFixture.data.values.interactiveApprovalModes = {};
      }
    });

    it.each([
      {
        command: '/opt/bin/opencode',
        stationApprovalRequests: undefined,
        override: { opencode: 'ask' },
        expected: 'ask',
      },
      {
        command: 'kiro-cli',
        stationApprovalRequests: true,
        override: undefined,
        expected: 'auto',
      },
      {
        command: 'kiro-cli',
        stationApprovalRequests: undefined,
        override: undefined,
        expected: undefined,
      },
    ] as const)(
      'carries the effective account default for $command ($expected)',
      async ({ command, override, stationApprovalRequests, expected }) => {
        accountPreferenceFixture.data.values.interactiveApprovalDefault =
          'auto';
        accountPreferenceFixture.data.values.interactiveApprovalModes =
          override ?? {};
        cachedAgentCatalog = {
          agents: [
            { slug: 'codex', execution: { agentConnectionId: 'custom-acp' } },
          ],
        };
        sessionCache.setQueryData(
          ['acp-connections'],
          [{ id: 'custom-acp', command, stationApprovalRequests }],
        );
        activeChatsStore.updateChat(sessionId, { projectSlug: undefined });
        try {
          const body = await bodyAfterSend();
          if (expected)
            expect(body).toMatchObject({ personalApprovalDefault: expected });
          else expect(body).not.toHaveProperty('personalApprovalDefault');
          expect(body).not.toHaveProperty('setApprovalMode');
        } finally {
          accountPreferenceFixture.data.values.interactiveApprovalDefault =
            undefined;
          accountPreferenceFixture.data.values.interactiveApprovalModes = {};
          sessionCache.removeQueries({ queryKey: ['acp-connections'] });
        }
      },
    );

    it('a Station that answered "no Project layer here" (404) gets the default as the pick it always was', async () => {
      const requestScope = {
        apiBase: 'http://api.test',
        authorityKey: 'person-a',
        isCurrent: () => true,
      };
      accountPreferenceFixture.requestScope = requestScope;
      accountPreferenceFixture.data.values.interactiveApprovalModes = {
        codex: 'never',
      };
      cachedAgentCatalog = {
        agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
      };
      // The SDK's scoped key, spelled out: prefix, Station, the verified
      // authority namespace, slug (the fixture chat is in `station`).
      const key = [
        'project-chat-defaults',
        'http://api.test',
        'authority-1',
        'station',
      ];
      expect(
        projectChatDefaultsQueryKey(requestScope, 'authority-1', 'station'),
      ).toEqual(key);
      sessionCache.setQueryData(key, null);
      try {
        const body = await bodyAfterSend();
        expect(body).toMatchObject({
          setApprovalMode: 'never',
          setApprovalModeBasedOn: null,
        });
        expect(body).not.toHaveProperty('personalApprovalDefault');
      } finally {
        sessionCache.removeQueries({ queryKey: key });
        accountPreferenceFixture.data.values.interactiveApprovalModes = {};
      }
    });

    it('outside a Project there is no Project layer: the default goes as the pick it always was', async () => {
      accountPreferenceFixture.requestScope = {
        apiBase: 'http://api.test',
        authorityKey: 'person-a',
        isCurrent: () => true,
      };
      accountPreferenceFixture.data.values.interactiveApprovalModes = {
        codex: 'never',
      };
      cachedAgentCatalog = {
        agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
      };
      activeChatsStore.updateChat(sessionId, { projectSlug: undefined });
      try {
        const body = await bodyAfterSend();
        expect(body).toMatchObject({
          setApprovalMode: 'never',
          setApprovalModeBasedOn: null,
        });
        expect(body).not.toHaveProperty('personalApprovalDefault');
      } finally {
        accountPreferenceFixture.data.values.interactiveApprovalModes = {};
      }
    });

    it('#4518: under a managed ceiling, outside a Project, the default goes as a hint the server lowers, never as a pick', async () => {
      accountPreferenceFixture.requestScope = {
        apiBase: 'http://api.test',
        authorityKey: 'person-a',
        isCurrent: () => true,
      };
      accountPreferenceFixture.data.values.interactiveApprovalModes = {
        codex: 'never',
      };
      cachedAgentCatalog = {
        agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
      };
      activeChatsStore.updateChat(sessionId, { projectSlug: undefined });
      managedCeilingFixture.current = 'auto';
      try {
        const body = await bodyAfterSend();
        expect(body).toMatchObject({ personalApprovalDefault: 'never' });
        expect(body).not.toHaveProperty('setApprovalMode');
      } finally {
        managedCeilingFixture.current = undefined;
        accountPreferenceFixture.data.values.interactiveApprovalModes = {};
      }
    });

    it('a hint the server did not apply is spent with the first send', async () => {
      accountPreferenceFixture.requestScope = {
        apiBase: 'http://api.test',
        authorityKey: 'person-a',
        isCurrent: () => true,
      };
      accountPreferenceFixture.data.values.interactiveApprovalModes = {
        codex: 'auto',
      };
      cachedAgentCatalog = {
        agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
      };
      try {
        await bodyAfterSend();
        expect(
          activeChatsStore.getSnapshot()[sessionId]?.queuedApprovalMode,
        ).toBeUndefined();
      } finally {
        accountPreferenceFixture.data.values.interactiveApprovalModes = {};
      }
    });

    it('a hint the server recorded becomes the chat’s folded decision', async () => {
      accountPreferenceFixture.requestScope = {
        apiBase: 'http://api.test',
        authorityKey: 'person-a',
        isCurrent: () => true,
      };
      accountPreferenceFixture.data.values.interactiveApprovalModes = {
        codex: 'auto',
      };
      cachedAgentCatalog = {
        agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
      };
      sendExecutionMessageMock.mockResolvedValueOnce({
        ...successReceipt(),
        approvalMode: {
          threadId: 'thread-1',
          recorded: true,
          approvalMode: 'auto',
          sequence: 7,
        },
      });
      try {
        await bodyAfterSend();
        expect(
          activeChatsStore.getSnapshot()[sessionId]?.approvalPostureSequence,
        ).toBe(7);
      } finally {
        accountPreferenceFixture.data.values.interactiveApprovalModes = {};
      }
    });

    it('drops another account’s inherited default while keeping explicit chat choices', async () => {
      activeChatsStore.updateChat(sessionId, {
        queuedApprovalMode: 'never',
        queuedApprovalDefaultNamespace: 'other-account',
      });
      expect(await bodyAfterSend()).not.toHaveProperty('setApprovalMode');
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        orchestrationStatus: 'idle',
        queuedApprovalMode: 'ask',
      });
      expect(await bodyAfterSend()).toMatchObject({ setApprovalMode: 'ask' });
    });

    it('an Agent default overrides the personal default and an explicit chat choice overrides both', async () => {
      accountPreferenceFixture.data.values.interactiveApprovalModes = {
        codex: 'never',
      };
      cachedAgentCatalog = {
        agents: [
          {
            slug: 'codex',
            execution: { agentConnectionId: 'codex', approvalMode: 'ask' },
          },
        ],
      };
      try {
        expect(await bodyAfterSend()).not.toHaveProperty('setApprovalMode');
        activeChatsStore.updateChat(sessionId, {
          queuedApprovalMode: 'auto',
          status: 'idle',
          orchestrationStatus: 'idle',
        });
        expect(await bodyAfterSend()).toMatchObject({
          setApprovalMode: 'auto',
        });
      } finally {
        accountPreferenceFixture.data.values.interactiveApprovalModes = {};
      }
    });

    it('carries a queued pick as setApprovalMode, compare-and-set against the folded decision', async () => {
      activeChatsStore.updateChat(sessionId, {
        queuedApprovalMode: 'ask',
        approvalPostureSequence: 41,
      });
      const body = await bodyAfterSend();
      expect(body).toMatchObject({
        setApprovalMode: 'ask',
        setApprovalModeBasedOn: 41,
      });
      expect(body.target.model?.options ?? {}).not.toHaveProperty(
        'approvalMode',
      );
    });

    it('a pick made having folded no decision says so (null), not "unconditional"', async () => {
      activeChatsStore.updateChat(sessionId, { queuedApprovalMode: 'auto' });
      expect(await bodyAfterSend()).toMatchObject({
        setApprovalMode: 'auto',
        setApprovalModeBasedOn: null,
      });
    });
  });

  it('uses the receipt conversation identity and preserves SSE-owned completion', async () => {
    sendExecutionMessageMock.mockResolvedValueOnce(successReceipt('conv-2'));
    const onActiveSessionChange = vi.fn();
    const { result } = renderHook(() =>
      useSendMessage('http://api.test', onActiveSessionChange),
    );

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'hello');
    });

    expect(assignConversationIdMock).toHaveBeenCalledWith(sessionId, 'conv-2');
    expect(onActiveSessionChange).toHaveBeenCalledWith(sessionId);
    // The request acknowledgement does not pretend the streamed turn is done;
    // turn.completed on the global orchestration SSE moves this to idle.
    expect(activeChatsStore.getSnapshot()[sessionId].status).toBe('sending');
  });

  it('a send the person makes clears notices about their last action and keeps failures', async () => {
    activeChatsStore.addEphemeralMessage(sessionId, {
      role: 'system',
      endsWhen: 'next-send',
      content: 'Model selected: **GPT**',
    });
    activeChatsStore.addEphemeralMessage(sessionId, {
      role: 'system',
      endsWhen: 'dismissed',
      sendFailure: true,
      content: 'Not sent: the engine refused it',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'hello');
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(
      activeChatsStore
        .getSnapshot()
        [sessionId]?.ephemeralMessages?.map((m) => m.content),
    ).toEqual(['Not sent: the engine refused it']);
  });

  it('an outbox replay is not the person sending and leaves their notices alone', async () => {
    activeChatsStore.addEphemeralMessage(sessionId, {
      role: 'system',
      endsWhen: 'next-send',
      content: 'Approval mode set to **Ask**',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'replayed',
        [],
        undefined,
        undefined,
        { dispatch: true } as never,
      );
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(
      activeChatsStore
        .getSnapshot()
        [sessionId]?.ephemeralMessages?.map((m) => m.content),
    ).toEqual(['Approval mode set to **Ask**']);
  });

  /**
   * archive#3782: a runtime chat is durable from its first successful turn —
   * that promotion IS what survives the reload, because `serializeActiveChats`
   * persists a chat only once it has a conversation identity. Asserting the
   * `assignConversationId` call alone would not notice the chat still being
   * dropped from the persisted set, so this asserts the persisted set itself.
   */
  it('promotes the chat to a durable, persistable conversation on its first successful turn', async () => {
    expect(
      serializeActiveChats(activeChatsStore.getSnapshot()),
    ).not.toContainEqual(expect.objectContaining({ sessionId }));
    sendExecutionMessageMock.mockResolvedValueOnce(
      successReceipt('conv-durable'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'remember this turn');
    });

    expect(activeChatsStore.getSnapshot()[sessionId].conversationId).toBe(
      'conv-durable',
    );
    expect(serializeActiveChats(activeChatsStore.getSnapshot())).toContainEqual(
      expect.objectContaining({
        sessionId,
        conversationId: 'conv-durable',
      }),
    );
    expect(
      activeChatDurableId(sessionId, activeChatsStore.getSnapshot()[sessionId]),
    ).toBe('conv-durable');
  });

  it('keeps a globally-created conversation global through completion, persistence, project navigation, and a follow-up', async () => {
    // archive#3147: the first turn ran in Station's global cwd. On the next
    // render a Project coding panel used to write its own projectSlug into
    // this durable chat, so the follow-up claimed a different workspace.
    activeChatsStore.updateChat(sessionId, {
      projectSlug: undefined,
      projectName: undefined,
      model: undefined,
      providerOptions: {},
    });
    sendExecutionMessageMock
      .mockResolvedValueOnce(successReceipt('global-conversation'))
      .mockResolvedValueOnce(successReceipt('global-conversation'));
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'first global turn');
    });

    // `turn.completed` settles UI state; the durable payload is what a
    // reload reads before the user navigates to a Project coding panel.
    activeChatsStore.updateChat(sessionId, { status: 'idle' });
    const persisted = serializeActiveChats(activeChatsStore.getSnapshot());
    const rehydrated = hydrateActiveChats(persisted)[sessionId];
    expect(rehydrated).toMatchObject({
      conversationId: 'global-conversation',
      projectSlug: undefined,
    });
    expect(shouldBindPanelProjectContext(rehydrated, 'station')).toBe(false);

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'second global turn');
    });

    const first = sendExecutionMessageMock.mock.calls[0]?.[1];
    const followUp = sendExecutionMessageMock.mock.calls[1]?.[1];
    expect(first).toMatchObject({
      conversationId: sessionId,
      target: { environment: { kind: 'current' }, agent: 'codex' },
    });
    expect(first.target).not.toHaveProperty('workspace');
    expect(followUp).toMatchObject({
      conversationId: 'global-conversation',
      target: { environment: { kind: 'current' }, agent: 'codex' },
    });
    expect(followUp.target).not.toHaveProperty('workspace');
  });

  it('reports a definite visual-skill refusal, then admission after the selection is removed', async () => {
    activeChatsStore.updateChat(sessionId, {
      skillExperienceDraftInvalid: true,
    });
    const onAdmission = vi.fn();
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'Submitted form',
        undefined,
        undefined,
        undefined,
        { queueOnBusy: true, onAdmission },
      );
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(onAdmission.mock.calls).toEqual([['not-invoked']]);
    activeChatsStore.updateChat(sessionId, {
      skillExperienceDraftInvalid: false,
    });
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'Submitted form',
        undefined,
        undefined,
        undefined,
        { queueOnBusy: true, onAdmission },
      );
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(onAdmission.mock.calls).toEqual([['not-invoked'], ['accepted']]);
  });

  it.each(['current', 'historical'] as const)(
    'refreshes a %s execution Session’s patch review after inbox placement',
    async (reviewedSession) => {
      const executionSessionId = 'current-execution-after-handoff';
      const conversationId = 'original-conversation';
      const historicalSessionId = 'prior-execution-before-handoff';
      const clientTurnId = 'queued-patch-comment';
      const scope = {
        apiBase: 'http://api.test',
        authorityKey: 'patch-review-owner',
        isCurrent: () => true,
      };
      accountPreferenceFixture.requestScope = scope;
      activeChatsStore.updateChat(sessionId, {
        status: 'sending',
        orchestrationSessionStarted: true,
        conversationId,
        currentSessionId: executionSessionId,
        messages: [
          {
            role: 'assistant',
            content: 'Earlier reply',
            sessionId: historicalSessionId,
          },
        ],
      });
      const unrelatedKeys = [
        [
          'turn-checkpoint-diff',
          scope.apiBase,
          scope.authorityKey,
          executionSessionId,
          'reviewed-turn',
          false,
        ],
        [
          'turn-checkpoint-diff',
          scope.apiBase,
          scope.authorityKey,
          'other-session',
          'turn',
          true,
        ],
        [
          'turn-checkpoint-diff',
          scope.apiBase,
          'other-authority',
          executionSessionId,
          'turn',
          true,
        ],
        [
          'turn-checkpoint-diff',
          'http://other-station.test',
          scope.authorityKey,
          executionSessionId,
          'turn',
          true,
        ],
        [
          'conversation-transcript',
          scope.apiBase,
          scope.authorityKey,
          executionSessionId,
        ],
      ];
      for (const key of unrelatedKeys) sessionCache.setQueryData(key, {});
      let sentWith: string | undefined;
      const readReview = vi.fn(async () => ({ sentWith }));
      const review = renderHook(() =>
        useQuery(
          {
            queryKey: [
              'turn-checkpoint-diff',
              scope.apiBase,
              scope.authorityKey,
              reviewedSession === 'current'
                ? executionSessionId
                : historicalSessionId,
              'reviewed-turn',
              true,
            ],
            queryFn: readReview,
            staleTime: Infinity,
          },
          sessionCache,
        ),
      );
      await waitFor(() =>
        expect(review.result.current.data).toEqual({ sentWith: undefined }),
      );
      const message = 'Please review.\n\nPatch comment fixture';
      queueExecutionMessageMock.mockImplementationOnce(async () => {
        sentWith = clientTurnId;
        return {
          outcome: 'queued',
          conversationId,
          clientTurnId,
          entry: {
            conversationId,
            clientTurnId,
            message,
            kind: 'follow-up',
            state: 'queued',
          },
        };
      });
      const { result } = renderHook(() => useSendMessage(scope.apiBase));
      await act(async () => {
        expect(
          await result.current(
            sessionId,
            'codex',
            conversationId,
            message,
            undefined,
            undefined,
            clientTurnId,
            { queueOnBusy: true },
          ),
        ).toBe(true);
      });
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
      await waitFor(() =>
        expect(review.result.current.data).toEqual({ sentWith: clientTurnId }),
      );
      for (const key of unrelatedKeys) {
        expect(sessionCache.getQueryState(key)?.isInvalidated).toBe(false);
      }
    },
  );

  it('reports busy form follow-up inbox admission', async () => {
    activeChatsStore.updateChat(sessionId, { status: 'sending' });
    const onAdmission = vi.fn();
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      expect(
        await result.current(
          sessionId,
          'codex',
          undefined,
          'Submitted form',
          undefined,
          undefined,
          undefined,
          { queueOnBusy: true, onAdmission },
        ),
      ).toBe(true);
    });
    expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
    expect(activeChatsStore.getSnapshot()[sessionId]?.queuedMessages).toEqual(
      [],
    );
    expect(onAdmission.mock.calls).toEqual([['accepted']]);
  });

  it('a busy follow-up queued with its files leaves them with the held message, not the composer', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      expect(
        await result.current(
          sessionId,
          'codex',
          undefined,
          'with a file',
          [stagedAttachment],
          undefined,
          undefined,
          { queueOnBusy: true, queueFilesOnBusy: true },
        ),
      ).toBe(true);
    });
    expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
    expect(queueExecutionMessageMock.mock.calls[0]?.[1]).toMatchObject({
      attachmentRefs: [stagedSnapshot.reference],
    });
    const chat = activeChatsStore.getSnapshot()[sessionId];
    expect(chat?.attachments ?? []).toEqual([]);
    expect(chat?.attachmentStages ?? []).toEqual([]);
  });

  it('without a host that holds files, a busy send with files stays in the composer', async () => {
    activeChatsStore.updateChat(sessionId, { status: 'sending' });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      expect(
        await result.current(
          sessionId,
          'codex',
          undefined,
          'with a file',
          [stagedAttachment],
          undefined,
          undefined,
          { queueOnBusy: true },
        ),
      ).toBe(false);
    });
    expect(queueExecutionMessageMock).not.toHaveBeenCalled();
  });

  it('reuses the same client turn id from the Retry affordance', async () => {
    sendExecutionMessageMock
      .mockRejectedValueOnce(new Error('temporarily unavailable'))
      .mockResolvedValueOnce(successReceipt());
    const onAdmission = vi.fn();
    const claimRetry = vi.fn().mockReturnValue(true);
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'retry me',
        undefined,
        undefined,
        undefined,
        { onAdmission, claimRetry },
      );
    });
    const firstId = sendExecutionMessageMock.mock.calls[0][1].clientTurnId;
    const retry = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1)?.action?.handler;
    expect(retry).toBeTypeOf('function');
    expect(onAdmission.mock.calls).toEqual([['indeterminate']]);

    await act(async () => {
      await retry?.();
    });
    expect(onAdmission.mock.calls).toEqual([['indeterminate'], ['accepted']]);
    expect(sendExecutionMessageMock.mock.calls[1][1].clientTurnId).toBe(
      firstId,
    );
    claimRetry.mockReturnValue(false);
    await act(async () => {
      await retry?.();
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
    expect(onAdmission.mock.calls).toEqual([['indeterminate'], ['accepted']]);
  });

  it.each(['stopped', 'foreground-indeterminate'])(
    'completes form Retry observation when its attempt is %s',
    async (outcome) => {
      sendExecutionMessageMock.mockRejectedValueOnce(
        new Error('temporary refusal'),
      );
      if (outcome === 'stopped') {
        sendExecutionMessageMock.mockImplementationOnce(
          (
            _base: string,
            _input: unknown,
            { signal }: { signal: AbortSignal },
          ) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              });
            }),
        );
      } else {
        sendExecutionMessageMock.mockRejectedValueOnce(
          Object.assign(new Error('Receipt unavailable'), {
            code: 'foreground_message_indeterminate',
            outcome: 'indeterminate',
          }),
        );
      }
      const onAdmission = vi.fn();
      const { result } = renderHook(() => ({
        send: useSendMessage('http://api.test'),
        cancel: useCancelMessage('http://api.test'),
      }));
      await act(async () => {
        await result.current.send(
          sessionId,
          'codex',
          undefined,
          'Submitted form',
          undefined,
          undefined,
          undefined,
          { onAdmission, claimRetry: () => true },
        );
      });
      const retry = activeChatsStore
        .getSnapshot()
        [sessionId]?.ephemeralMessages?.at(-1)?.action?.handler;
      expect(retry).toBeTypeOf('function');
      await act(async () => {
        const retryAttempt = retry?.();
        if (outcome === 'stopped') {
          await vi.waitFor(() =>
            expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2),
          );
          await result.current.cancel(sessionId);
          await retryAttempt;
        } else {
          await expect(retryAttempt).rejects.toMatchObject({
            code: 'foreground_message_indeterminate',
          });
        }
      });
      expect(onAdmission.mock.calls).toEqual([
        ['indeterminate'],
        ['indeterminate'],
      ]);
    },
  );

  it('marks a failed send as a send-failure notice, which the composer repeats', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new Error('temporarily unavailable'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'will fail');
    });

    const notice = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1);
    expect(notice?.content).toBeTruthy();
    expect(notice?.sendFailure).toBe(true);
  });

  it('renders a workspace-resume hint instead of a Model-connection hint for an orchestration refusal', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(
        400,
        "This conversation's worktree is gone and cannot be resumed.",
        'continuation_workspace_worktree_gone',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'resume me');
    });

    const notice = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1)?.content;
    expect(notice).toContain('This chat can’t continue');
    expect(notice).not.toMatch(/Provider/i);
    expect(
      activeChatsStore.getSnapshot()[sessionId]?.ephemeralMessages?.at(-1)
        ?.action,
    ).toBeUndefined();
  });

  // The server wraps every failed engine start in SESSION_START_INDETERMINATE.
  // The engine's own failure must still be translated (an expired login
  // stays "sign-in has expired"), but the notice must not offer a blind
  // Retry: the start may have created the session, and Codex then refuses a
  // resend with "thread … already has an active writer".
  it.each([
    [
      'thread t-1 already has an active writer',
      /^\*\*The chat didn't start\*\*\n\nStation couldn’t complete this request\./,
    ],
    [
      'OAuth session expired and could not be refreshed',
      /^\*\*This engine’s sign-in has expired\*\*/,
    ],
  ])(
    'an indeterminate start (%s) keeps its cause, restores the draft, and withholds Retry',
    async (cause, notice) => {
      sendExecutionMessageMock.mockRejectedValueOnce(
        new CodedOrchestrationError(
          400,
          `${cause}. Provider session creation may have completed. Inspect the session before retrying.`,
          'SESSION_START_INDETERMINATE',
        ),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));

      await act(async () => {
        await result.current(sessionId, 'codex', undefined, 'continue');
      });

      const chat = activeChatsStore.getSnapshot()[sessionId];
      const last = chat?.ephemeralMessages?.at(-1);
      expect(last?.content).toMatch(notice);
      expect(last?.content).toContain('Check it before sending again');
      expect(last?.content).toContain('Your message is back in the box below.');
      expect(last?.content).not.toContain('Retrying may help');
      expect(last?.content).not.toContain('Provider session creation');
      expect(last?.action).toBeUndefined();
      expect(chat?.input).toBe('continue');
      expect(chat?.orchestrationSessionStarted).not.toBe(true);
    },
  );

  it('a chat blocked by a failed start names the cause and starts again with the same message, once', async () => {
    const held = () =>
      new CodedOrchestrationError(
        409,
        "Kiro is not installed. Station couldn't confirm that this chat's agent stopped after it failed to start. Your message wasn't sent.",
        'session_start_held',
      );
    // Rebuilt from its unsent messages after a reload, a chat has no name yet.
    activeChatsStore.updateChat(sessionId, { agentName: '' });
    cachedAgentCatalog = { agents: [{ slug: 'codex', name: 'Build helper' }] };
    sendExecutionMessageMock.mockRejectedValueOnce(held());
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'continue');
    });

    const blocked = activeChatsStore.getSnapshot()[sessionId];
    const notice = blocked?.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain('**Build helper couldn’t start**');
    expect(notice?.content).toContain('Kiro is not installed.');
    expect(notice?.content).toContain('Your message wasn’t sent.');
    expect(notice?.content).toContain('Your message is back in the box below.');
    expect(notice?.action).toMatchObject({
      label: 'Start again',
      note: 'Continues from this chat’s history',
    });
    expect(blocked?.input).toBe('continue');
    expect(blocked?.status).not.toBe('error');
    const first = sendExecutionMessageMock.mock.calls.at(-1)![1];
    expect(first).not.toHaveProperty('startAgain');

    await act(async () => {
      await notice!.action!.handler();
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
    expect(sendExecutionMessageMock.mock.calls.at(-1)![1]).toMatchObject({
      startAgain: true,
      message: 'continue',
      clientTurnId: first.clientTurnId,
    });
    // This chat never began, so nothing on Station knows it.
    expect(
      sendExecutionMessageMock.mock.calls.at(-1)![1].conversationId,
    ).not.toBe(first.conversationId);
    expect(activeChatsStore.getSnapshot()[sessionId]?.input).toBe('');
    expect(
      activeChatsStore.getSnapshot()[sessionId]?.ephemeralMessages,
    ).toEqual([]);
  });

  it.each([
    ['Start again', 'session_start_held'],
    ['Retry', 'provider_session_start_failed'],
  ])(
    '%s goes through the box’s own text and keeps a file added since',
    async (label, code) => {
      const typedSince = 'and list what is open';
      const setBox = (input: string) =>
        activeChatsStore.updateChat(sessionId, { input });
      const takenText = {
        text: 'continue',
        left: vi.fn(),
        giveBack: vi.fn(() => setBox('continue')),
        resend: vi.fn((send) => {
          setBox(typedSince);
          return send({ onDurable: vi.fn(), takenText });
        }),
      } as unknown as TakenComposerText;
      sendExecutionMessageMock.mockRejectedValueOnce(
        new CodedOrchestrationError(409, 'The engine stopped.', code),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          sessionId,
          'codex',
          undefined,
          'continue',
          undefined,
          undefined,
          undefined,
          { takenText },
        );
      });
      const file = { id: 'later', name: 'notes.md' } as FileAttachment;
      activeChatsStore.updateChat(sessionId, {
        input: `continue\n${typedSince}`,
        attachments: [file],
      });
      const { action } = activeChatsStore
        .getSnapshot()
        [sessionId]!.ephemeralMessages!.at(-1)!;
      expect(action?.label).toBe(label);
      await act(async () => {
        await action!.handler();
      });
      expect(takenText.resend).toHaveBeenCalledTimes(1);
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
      const after = activeChatsStore.getSnapshot()[sessionId];
      expect(after?.input).toBe(typedSince);
      expect(after?.attachments).toEqual([file]);
    },
  );

  it('a blocked chat still goes on after its refused message was edited: Send, then Start again with the new words', async () => {
    const held = () =>
      new CodedOrchestrationError(
        409,
        'The engine stopped.',
        'session_start_held',
      );
    const card = () =>
      activeChatsStore.getSnapshot()[sessionId]?.ephemeralMessages?.at(-1);
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    const send = (text: string) =>
      act(async () => {
        await result.current(sessionId, 'codex', undefined, text);
      });
    sendExecutionMessageMock.mockRejectedValueOnce(held());
    await send('continue');
    expect(card()?.action?.label).toBe('Start again');

    // Typing below it changes nothing; editing it takes the button away.
    const type = (input: string) =>
      act(() => activeChatsStore.updateChat(sessionId, { input }));
    type('continue\nand list what is open');
    expect(card()?.action?.label).toBe('Start again');
    type('continue, but briefly');
    expect(card()?.content).toContain('couldn’t start');
    expect(card()?.action).toBeUndefined();

    sendExecutionMessageMock.mockRejectedValueOnce(held());
    await send('continue, but briefly');
    expect(card()?.action?.label).toBe('Start again');
    await act(async () => {
      await card()!.action!.handler();
    });
    expect(sendExecutionMessageMock.mock.calls.at(-1)![1]).toMatchObject({
      startAgain: true,
      message: 'continue, but briefly',
    });
  });

  it('a failed start’s card goes once the person sends again', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(
        400,
        'Kiro is not installed.',
        'provider_session_start_failed',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'continue');
    });
    const card = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1);
    expect(card?.content).toContain('Your message is back in the box below.');

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'continue');
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
    expect(
      activeChatsStore.getSnapshot()[sessionId]?.ephemeralMessages,
    ).toEqual([]);
  });

  // archive#3690: the queue path stopped attributing a
  // Station-side refusal to the agent, but the direct composer path still
  // wrote `status: 'error'` — which `chatLifecycleLabel` turns into "Failed"
  // in the inbox, outranking the server's truthful "Completed". The agent
  // never ran. Covering the store state here, and the label it derives in
  // `home-view-model.test.ts`, spans the whole misattribution.
  it('does not mark the chat failed when Station refuses a send into an ended session', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(400, 'This chat has ended.', 'session_ended'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'one more thing');
    });

    const chat = activeChatsStore.getSnapshot()[sessionId];
    expect(chat?.status).not.toBe('error');
    // The refusal is still surfaced — as a notice about the SESSION, with no
    // Retry, because it is permanent for this conversation.
    const notice = chat?.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain('This chat has ended');
    expect(notice?.action).toBeUndefined();
    // Unknown access (no open read answer): the full hint stands.
    expect(notice?.content).toContain('Start a new chat to continue.');
  });

  it('an ended-session notice names no new chat to a caller the server refused one', async () => {
    activeChatsStore.updateChat(sessionId, {
      conversationOpenState: {
        callerAccess: { continue: true, startChat: false },
      } as never,
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(400, 'This chat has ended.', 'session_ended'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'one more thing');
    });

    const notice = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain('This chat has ended');
    expect(notice?.content).not.toMatch(/new chat/i);
  });

  // #1796 G2: a full-access refusal is decided before anything runs. It is
  // neither a failed chat nor a temporary failure: no "Failed", no
  // "Retrying may help", and the only way on is an explicit send at the
  // chat's current mode, which must not carry full access again.
  it('a refused full access is not a failure: the draft returns and the resend drops full access', async () => {
    accountPreferenceFixture.data.values.interactiveApprovalModes = {
      codex: 'never',
    };
    cachedAgentCatalog = {
      agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
    };
    activeChatsStore.updateChat(sessionId, { queuedApprovalMode: 'never' });
    sendExecutionMessageMock.mockRejectedValueOnce(
      Object.assign(
        new CodedOrchestrationError(
          403,
          "Full access was not applied. Only this Station's operator can allow full access, for this device (id ffb80147).",
          'approval-full-access-not-granted',
        ),
        {
          details: {
            requested: 'never',
            requester: {
              kind: 'device',
              deviceId: 'ffb80147',
              deviceName: 'Laptop CLI',
            },
            station: {},
            grant: {
              by: 'operator',
              scope: 'approval:full-access',
              uiSteps: ["Open the Station desktop app on the Station's host."],
              cli: 'station environment access scope ffb80147 --add approval:full-access',
            },
          },
        },
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'hello');
    });

    const chat = activeChatsStore.getSnapshot()[sessionId];
    expect(chat?.status).toBe('idle');
    expect(chat?.error).toBeUndefined();
    expect(chat?.queuedApprovalMode).toBeUndefined();
    expect(chat?.input).toBe('hello');
    expect(chat?.ephemeralMessages).toHaveLength(1);
    const notice = chat?.ephemeralMessages?.[0];
    expect(notice?.content).toBe('Full access was not applied.');
    expect(notice?.sendFailure).toBe(true);
    expect(notice?.content).not.toContain('Retrying may help');
    expect(notice?.fullAccessRefusal).toMatchObject({
      outcome: 'message-not-sent',
      draftRestored: true,
      details: { requester: { kind: 'device', deviceName: 'Laptop CLI' } },
    });
    expect(notice?.action?.label).toBe(
      'Send without full access (current mode: Default)',
    );
    expect(JSON.stringify(sendExecutionMessageMock.mock.calls[0])).toContain(
      '"never"',
    );

    await act(async () => {
      notice?.action?.handler();
    });
    await vi.waitFor(() =>
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2),
    );
    expect(
      JSON.stringify(sendExecutionMessageMock.mock.calls[1]),
    ).not.toContain('"never"');
    expect(activeChatsStore.getSnapshot()[sessionId]?.input).toBe('');
  });

  // A message Station composed (Continue after a restart) took nothing from
  // the composer: the refusal says nothing came back, and the resend keeps
  // its key and leaves what the person has typed since.
  it('a refused full access on a composed message neither claims nor clears a draft', async () => {
    accountPreferenceFixture.data.values.interactiveApprovalModes = {
      codex: 'never',
    };
    cachedAgentCatalog = {
      agents: [{ slug: 'codex', execution: { agentConnectionId: 'codex' } }],
    };
    activeChatsStore.updateChat(sessionId, { queuedApprovalMode: 'never' });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(
        403,
        'Full access was not applied.',
        'approval-full-access-not-granted',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'Continue please',
        [],
        undefined,
        'continue-interrupted:turn-boundary:1',
        { preserveComposer: true },
      );
    });

    const notice =
      activeChatsStore.getSnapshot()[sessionId]?.ephemeralMessages?.[0];
    expect(notice?.fullAccessRefusal).toMatchObject({
      outcome: 'message-not-sent',
      draftRestored: false,
    });
    expect(activeChatsStore.getSnapshot()[sessionId]?.input).toBe('');

    // Even a draft that happens to read exactly like the prompt is the
    // person's own.
    activeChatsStore.updateChat(sessionId, { input: 'Continue please' });
    await act(async () => {
      notice?.action?.handler();
    });
    await vi.waitFor(() =>
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2),
    );
    expect(sendExecutionMessageMock.mock.calls[1]?.[1]).toMatchObject({
      message: 'Continue please',
      clientTurnId: 'continue-interrupted:turn-boundary:1',
    });
    expect(activeChatsStore.getSnapshot()[sessionId]?.input).toBe(
      'Continue please',
    );
  });

  // The discriminating counter-case: an ordinary send failure is NOT a
  // Station-side refusal and must still read as an error, or the fix above
  // would have silently swallowed real failures.
  it('still marks the chat failed for a non-terminal send failure', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(500, 'Provider exploded.', 'provider_error'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'hello');
    });

    expect(activeChatsStore.getSnapshot()[sessionId]?.status).toBe('error');
  });

  // #2708 A-3a: a send refused by the validation middleware, as the REAL
  // execution fetcher throws it, reads as the server's reason.
  it('shows a validation refusal from the real fetcher by its reason', async () => {
    const actual = await vi.importActual<
      typeof import('@kontourai/station-sdk/client')
    >('@kontourai/station-sdk/client');
    const previous = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: 'Validation failed',
          details: {
            formErrors: [],
            fieldErrors: { message: ['Write a message to send.'] },
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    let refusal: unknown;
    try {
      refusal = await actual
        .sendExecutionMessage('http://api.test', {} as never)
        .catch((caught: unknown) => caught);
    } finally {
      globalThis.fetch = previous;
    }
    sendExecutionMessageMock.mockRejectedValueOnce(refusal);
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'hello');
    });

    const chat = activeChatsStore.getSnapshot()[sessionId];
    expect(chat?.error).toBe('Write a message to send.');
    const notice = chat?.messages?.at(-1)?.deliveryNotice?.description ?? '';
    expect(notice).toContain('Write a message to send.');
    expect(notice).not.toContain('Validation failed');
  });

  // The route's own refusal body for an engine that cannot take the attached
  // images (`orchestration.ts` dispatch catch + the forwarded
  // `attachment_input_unsupported` code), thrown by the REAL fetcher. The
  // generic fallback called it possibly "temporary" and offered Retry, which
  // sends the same attachments into the same refusal.
  it('an attachment refusal is not presented as transient: no Retry, a Remove attachments action', async () => {
    const actual = await vi.importActual<
      typeof import('@kontourai/station-sdk/client')
    >('@kontourai/station-sdk/client');
    const previous = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: 'This engine did not advertise image attachment support.',
          receipt: {
            commandId: 'cmd-1',
            commandType: 'sendTurn',
            threadId: sessionId,
            status: 'rejected',
          },
          receiptStatus: 'persisted',
          code: 'attachment_input_unsupported',
          retryable: false,
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    let refusal: unknown;
    try {
      refusal = await actual
        .sendExecutionMessage('http://api.test', {} as never)
        .catch((caught: unknown) => caught);
    } finally {
      globalThis.fetch = previous;
    }
    expect(refusal).toMatchObject({ code: 'attachment_input_unsupported' });
    activeChatsStore.updateChat(sessionId, {
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    sendExecutionMessageMock.mockRejectedValueOnce(refusal);
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'grok-build', undefined, 'look', [
        stagedAttachment,
      ]);
    });

    let chat = activeChatsStore.getSnapshot()[sessionId];
    const notice = chat?.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain(
      "**This engine can't take these attachments**",
    );
    expect(notice?.content).toContain('Nothing was sent.');
    expect(notice?.content).not.toContain('Retrying may help');
    expect(notice?.action?.label).toBe('Remove attachments');
    // The handshake answer the composer reads is re-read, not left cached.
    expect(invalidateMock).toHaveBeenCalledWith(['connections', 'engines']);
    // A refused first send changes what the session list says (Draft ->
    // first-send failure); the composer's model gate reads it from there.
    expect(invalidateMock).toHaveBeenCalledWith(['orchestration-sessions']);
    // The refused attachments came back to the composer with the draft...
    expect(chat?.attachments).toEqual([stagedAttachment]);
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    try {
      await act(async () => {
        await notice?.action?.handler();
      });
    } finally {
      globalThis.fetch = previous;
    }
    // ...and the action takes them back off, leaving the text sendable.
    chat = activeChatsStore.getSnapshot()[sessionId];
    expect(chat?.attachments).toEqual([]);
    expect(chat?.attachmentStages).toEqual([]);
    expect(chat?.input).toBe('look');
  });

  it('a full disk is named by its computer, and the text can go without the file', async () => {
    activeChatsStore.updateChat(sessionId, {
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "The computer Station runs on is almost full, so the file wasn't added. Free up some space and add it again.",
        ),
        { code: 'attachment_disk_low', status: 400 },
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'grok-build', undefined, 'look', [
        stagedAttachment,
      ]);
    });
    const chat = activeChatsStore.getSnapshot()[sessionId];
    const notice = chat?.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain('**Not enough free space**');
    expect(notice?.content).toContain('is almost full');
    expect(notice?.action?.label).toBe('Remove attachments');
    expect(chat?.input).toBe('look');
    expect(chat?.attachments).toEqual([stagedAttachment]);
  });

  describe('a separate copy that could not be made', () => {
    const refuse = () =>
      sendExecutionMessageMock.mockRejectedValueOnce(
        new CodedOrchestrationError(
          409,
          'worktree_unavailable: Cannot provision isolated worktree from a dirty repository: the Project folder has 1 uncommitted change (draft.txt).',
          'worktree_unavailable',
        ),
      );
    const send = async () => {
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'codex', undefined, 'round the tides');
      });
      return activeChatsStore
        .getSnapshot()
        [sessionId]?.ephemeralMessages?.at(-1);
    };
    const sent = (index: number) =>
      sendExecutionMessageMock.mock.calls[index]![1];

    it('chosen for this chat, offers the folder itself first and sends the same message there', async () => {
      activeChatsStore.updateChat(sessionId, {
        startWorkspaceMode: 'worktree',
      });
      refuse();
      const notice = await send();
      expect(notice?.content).toContain(
        'Commit or discard it, or start without a separate copy.',
      );
      expect(notice?.action?.label).toBe('Start without a separate copy');
      expect(notice?.secondAction?.label).toBe('Retry');
      await act(async () => {
        await notice?.action?.handler();
      });
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
      expect(sent(0)).toMatchObject({ startWorkspaceMode: 'worktree' });
      expect(sent(1)).toMatchObject({
        startWorkspaceMode: 'shared',
        message: 'round the tides',
      });
      // Another request, not a repeat of the refused one.
      expect(sent(1).clientTurnId).not.toBe(sent(0).clientTurnId);
    });

    it('Retry beside it asks for the worktree again, after a commit', async () => {
      activeChatsStore.updateChat(sessionId, {
        startWorkspaceMode: 'worktree',
      });
      refuse();
      const notice = await send();
      await act(async () => {
        await notice?.secondAction?.handler();
      });
      expect(sent(1)).toMatchObject({
        startWorkspaceMode: 'worktree',
        message: 'round the tides',
        clientTurnId: sent(0).clientTurnId,
      });
    });

    it('both buttons go once the words in the box are others than the refused ones', async () => {
      activeChatsStore.updateChat(sessionId, {
        startWorkspaceMode: 'worktree',
      });
      refuse();
      await send();
      const card = () =>
        activeChatsStore.getSnapshot()[sessionId]?.ephemeralMessages?.at(-1);
      expect(card()?.secondAction?.label).toBe('Retry');
      activeChatsStore.updateChat(sessionId, { input: 'round the moon' });
      expect(card()?.content).toContain('start without a separate copy');
      expect(card()?.action).toBeUndefined();
      expect(card()?.secondAction).toBeUndefined();
    });

    it('set for the Project, names its settings and offers no button that would be refused', async () => {
      refuse();
      const notice = await send();
      expect(notice?.content).toContain(
        'choose “Work in the folder” in the Project’s settings.',
      );
      expect(notice?.content).not.toContain('start without a separate copy');
      expect(notice?.action?.label).toBe('Retry');
      expect(notice?.secondAction).toBeUndefined();
    });
  });

  // #3290: Station could not apply its approval mode to OpenCode. Sending
  // again is refused again until the user's configuration or the chat's mode
  // changes, so the notice names that step and offers no Retry.
  it('an approval-governance refusal is not presented as transient: no Retry, the next step named', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(
        400,
        "Station can't apply its approval mode to OpenCode, so the chat was not started: your OpenCode configuration overrides Station's approval rules for bash in the build agent (it would run without asking).",
        'acp_approval_governance_refused',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'opencode', undefined, 'run it');
    });
    const notice = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain(
      "**Station's approval mode wasn't applied**",
    );
    expect(notice?.content).toContain('for bash in the build agent');
    expect(notice?.content).toContain(
      'Change the OpenCode setting or mode named above.',
    );
    expect(notice?.content).not.toContain('Retrying may help');
    expect(notice?.action).toBeUndefined();
  });

  describe('expectedEngine precondition', () => {
    const catalog = (
      agents: Array<{
        slug: string;
        execution?: { agentConnectionId?: string };
      }>,
      catalogState?: string,
    ) => ({ agents, ...(catalogState ? { catalogState } : {}) });
    const sendFirst = async (slug = 'station') => {
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, slug, undefined, 'hello');
      });
      return sendExecutionMessageMock.mock.calls.at(-1)?.[1].target;
    };
    beforeEach(() => {
      // A new chat with no Project: its environment is explicitly this Station.
      activeChatsStore.updateChat(sessionId, { projectSlug: undefined });
    });

    it.each([
      ['an unbound Agent', undefined, { kind: 'station' }],
      [
        'an Agent bound to an engine connection',
        'opencode',
        { kind: 'connection', connectionId: 'opencode' },
      ],
    ] as const)(
      'states the engine the snapshot showed for %s on a first send',
      async (_label, bound, expected) => {
        cachedAgentCatalog = catalog([
          {
            slug: 'station',
            ...(bound ? { execution: { agentConnectionId: bound } } : {}),
          },
        ]);
        expect((await sendFirst()).expectedEngine).toEqual(expected);
      },
    );

    it('states nothing when the snapshot may not be what the user saw', async () => {
      cachedAgentCatalog = catalog([{ slug: 'station' }], 'reconciling');
      expect(await sendFirst()).not.toHaveProperty('expectedEngine');
      cachedAgentCatalog = catalog([{ slug: 'someone-else' }]);
      expect(await sendFirst()).not.toHaveProperty('expectedEngine');
      cachedAgentCatalog = undefined;
      sessionCache.clear();
      expect(await sendFirst()).not.toHaveProperty('expectedEngine');
    });

    // The exclusions of the first-send gate. Each is a place where the cache
    // may be arbitrarily newer or older than what the send was composed on.
    it('states nothing for a replayed (queued/offline) send, whatever the cache holds', async () => {
      cachedAgentCatalog = catalog([{ slug: 'station' }]);
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          sessionId,
          'station',
          undefined,
          'hello',
          [],
          undefined,
          undefined,
          {
            dispatch: true,
          } as never,
        );
      });
      const target = sendExecutionMessageMock.mock.calls.at(-1)?.[1].target;
      expect(target).not.toHaveProperty('expectedEngine');
    });

    it('states nothing when the caller names an existing conversation', async () => {
      cachedAgentCatalog = catalog([{ slug: 'station' }]);
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          sessionId,
          'station',
          'conversation:named',
          'hello',
        );
      });
      const target = sendExecutionMessageMock.mock.calls.at(-1)?.[1].target;
      expect(target).not.toHaveProperty('expectedEngine');
    });

    // Under an execution override the target takes the engine from the
    // OVERRIDE's binding, so the expectation must come from that row, not the
    // profile's. Reading the profile row would refuse every override send.
    it('reads the override Agent row, not the profile row, under an execution override', async () => {
      cachedAgentCatalog = catalog([
        { slug: 'reviewer' },
        { slug: 'codex', execution: { agentConnectionId: 'codex-connection' } },
      ]);
      activeChatsStore.updateChat(sessionId, { executionAgentId: 'codex' });
      expect((await sendFirst('reviewer')).expectedEngine).toEqual({
        kind: 'connection',
        connectionId: 'codex-connection',
      });
    });

    it('states nothing for a Project chat, whose environment is the Project default', async () => {
      cachedAgentCatalog = catalog([{ slug: 'station' }]);
      activeChatsStore.updateChat(sessionId, { projectSlug: 'station' });
      expect(await sendFirst()).not.toHaveProperty('expectedEngine');
    });

    it('states nothing once the conversation is bound to an engine', async () => {
      cachedAgentCatalog = catalog([{ slug: 'station' }]);
      activeChatsStore.updateChat(sessionId, {
        conversationId: 'conversation:existing',
      });
      expect(await sendFirst()).not.toHaveProperty('expectedEngine');
    });

    // The refusal is the point: no Retry (a blind resend would run on the new
    // engine without the user having looked), and the snapshot is re-read so
    // the chips and the next send state the engine it is on now.
    it('a changed engine is not retried blindly and re-reads the snapshot', async () => {
      const actual = await vi.importActual<
        typeof import('@kontourai/station-sdk/client')
      >('@kontourai/station-sdk/client');
      const previous = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: false,
            error:
              "Agent 'station' now runs on engine connection 'opencode', not Station's own engine as this request expected. Re-read the Agent and choose again.",
            code: 'execution_engine_changed',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch;
      let refusal: unknown;
      try {
        refusal = await actual
          .sendExecutionMessage('http://api.test', {} as never)
          .catch((caught: unknown) => caught);
      } finally {
        globalThis.fetch = previous;
      }
      expect(refusal).toMatchObject({ code: 'execution_engine_changed' });
      cachedAgentCatalog = catalog([{ slug: 'station' }]);
      sendExecutionMessageMock.mockRejectedValueOnce(refusal);
      const { result } = renderHook(() => useSendMessage('http://api.test'));

      await act(async () => {
        await result.current(sessionId, 'station', undefined, 'hello');
      });

      const notice = activeChatsStore
        .getSnapshot()
        [sessionId]?.ephemeralMessages?.at(-1);
      expect(notice?.content).toContain(
        '**This Agent now runs somewhere else**',
      );
      expect(notice?.content).toContain('Nothing was sent.');
      expect(notice?.content).not.toContain('Retrying may help');
      expect(notice?.action).toBeUndefined();
      expect(invalidateMock).toHaveBeenCalledWith(['agents']);
      expect(invalidateMock).toHaveBeenCalledWith(['acp-connections']);
      expect(invalidateMock).toHaveBeenCalledWith(['connections', 'engines']);
    });
  });

  // The engine refuses a new session's model it did not offer
  // (`model_not_advertised`, thrown by the REAL fetcher). Retrying sends the same model into the same refusal; the picker's
  // snapshot of the Agent, its engine and that list is what let it be chosen.
  it('a model the engine did not offer is not presented as transient: no Retry, snapshots re-read', async () => {
    const actual = await vi.importActual<
      typeof import('@kontourai/station-sdk/client')
    >('@kontourai/station-sdk/client');
    const previous = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          error:
            "ACP model value unsupported: connection 'opencode' did not advertise 'gpt-6.1-sol' for this session.",
          code: 'model_not_advertised',
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    let refusal: unknown;
    try {
      refusal = await actual
        .sendExecutionMessage('http://api.test', {} as never)
        .catch((caught: unknown) => caught);
    } finally {
      globalThis.fetch = previous;
    }
    expect(refusal).toMatchObject({ code: 'model_not_advertised' });
    sendExecutionMessageMock.mockRejectedValueOnce(refusal);
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'station', undefined, 'hello');
    });

    const chat = activeChatsStore.getSnapshot()[sessionId];
    const notice = chat?.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain(
      "**This engine doesn't offer that model**",
    );
    expect(notice?.content).toContain("'GPT 6.1 Sol'");
    expect(notice?.content).toContain('Nothing was sent.');
    expect(notice?.content).not.toContain('Retrying may help');
    expect(notice?.content).not.toContain('may already have started');
    expect(notice?.action).toBeUndefined();
    // Not terminal: the same chat takes another model on the next send.
    expect(notice).not.toHaveProperty('terminalSession');
    expect(invalidateMock).toHaveBeenCalledWith(['agents']);
    expect(invalidateMock).toHaveBeenCalledWith(['acp-connections']);
    expect(invalidateMock).toHaveBeenCalledWith(['connections', 'engines']);
  });

  // A send refused because an earlier start on this Session is held (the
  // REAL fetcher's error). Nothing was sent, nothing failed: the chat is not
  // marked failed and there is no blind Retry.
  it.each([
    'turn_start_held',
    'turn_start_held_until_restart',
    'turn_start_busy',
    'conversation_predecessor_engine_live',
  ])(
    'a %s refusal neither marks the chat failed nor offers Retry',
    async (code) => {
      const actual = await vi.importActual<
        typeof import('@kontourai/station-sdk/client')
      >('@kontourai/station-sdk/client');
      const previous = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: false,
            error: `Session already has a turn start in progress: ${sessionId}.`,
            code,
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch;
      let refusal: unknown;
      try {
        refusal = await actual
          .sendExecutionMessage('http://api.test', {} as never)
          .catch((caught: unknown) => caught);
      } finally {
        globalThis.fetch = previous;
      }
      expect(refusal).toMatchObject({ code });
      sendExecutionMessageMock.mockRejectedValueOnce(refusal);
      const { result } = renderHook(() => useSendMessage('http://api.test'));

      await act(async () => {
        await result.current(sessionId, 'station', undefined, 'hello');
      });

      const chat = activeChatsStore.getSnapshot()[sessionId];
      expect(chat?.status).not.toBe('error');
      // The refused text is restored, and the notice says so.
      expect(chat?.input).toBe('hello');
      const notice = chat?.ephemeralMessages?.at(-1);
      expect(notice?.content).toMatch(
        /Your earlier message may still be running|Another start is still in progress|The previous agent is still stopping/,
      );
      expect(notice?.content).toContain(
        'Your message is back in the box below.',
      );
      expect(notice?.action).toBeUndefined();
    },
  );

  it('restores supervised attachments and stage refs after a definitive rejection', async () => {
    activeChatsStore.updateChat(sessionId, {
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(
        400,
        'Attachment was refused.',
        'attachment_refused',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'retry this attachment',
        [stagedAttachment],
      );
    });

    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    sendExecutionMessageMock.mockResolvedValueOnce(successReceipt());
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'retry this attachment',
        [stagedAttachment],
      );
    });
    expect(sendExecutionMessageMock).toHaveBeenLastCalledWith(
      'http://api.test',
      expect.objectContaining({
        attachmentRefs: [stagedSnapshot.reference],
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('does not restore consumed stages after an accepted send', async () => {
    activeChatsStore.updateChat(sessionId, {
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'accepted attachment',
        [stagedAttachment],
      );
    });
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      attachments: [],
      attachmentStages: [],
    });
  });

  it('does not restore a stage after an indeterminate send', async () => {
    const { ForegroundMessageIndeterminateError } = await import(
      '@kontourai/station-sdk/client'
    );
    activeChatsStore.updateChat(sessionId, {
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ForegroundMessageIndeterminateError(409, 'Receipt unknown.', {
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
        receipt: {
          commandId: 'command-1',
          threadId: 'observed-session',
          commandType: 'startSession',
          status: 'accepted',
          createdAt: '2026-08-25T00:00:00.000Z',
        },
        receiptStatus: 'unavailable',
        session: {
          threadId: 'observed-session',
          provider: 'codex',
          status: 'running',
          createdAt: '2026-08-25T00:00:00.000Z',
          updatedAt: '2026-08-25T00:00:00.000Z',
        },
      }),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await expect(
        result.current(sessionId, 'codex', undefined, 'do not replay stage', [
          stagedAttachment,
        ]),
      ).rejects.toMatchObject({ outcome: 'indeterminate' });
    });
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      attachments: [],
      attachmentStages: [],
    });
  });

  it('restores legacy-inline attachments without inventing stage refs', async () => {
    const legacySnapshot = {
      ...stagedSnapshot,
      delivery: 'legacy-inline' as const,
      reference: undefined,
    };
    activeChatsStore.updateChat(sessionId, {
      attachments: [stagedAttachment],
      attachmentStages: [legacySnapshot],
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(
        400,
        'Legacy attachment refused.',
        'attachment_refused',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'retry legacy attachment',
        [stagedAttachment],
      );
    });
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      attachments: [stagedAttachment],
      attachmentStages: [legacySnapshot],
    });
  });

  it('does not retry an actual SDK indeterminate foreground error and preserves its session evidence', async () => {
    const { ForegroundMessageIndeterminateError } = await import(
      '@kontourai/station-sdk/client'
    );
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ForegroundMessageIndeterminateError(
        409,
        'The foreground receipt could not be persisted.',
        {
          code: 'foreground_message_indeterminate',
          outcome: 'indeterminate',
          receipt: {
            commandId: 'command-1',
            threadId: 'observed-session',
            commandType: 'startSession',
            status: 'accepted',
            createdAt: '2026-08-13T00:00:00.000Z',
          },
          receiptStatus: 'unavailable',
          session: {
            threadId: 'observed-session',
            provider: 'codex',
            status: 'running',
            createdAt: '2026-08-13T00:00:00.000Z',
            updatedAt: '2026-08-13T00:00:00.000Z',
          },
        },
      ),
    );
    const onActiveSessionChange = vi.fn();
    const { result } = renderHook(() =>
      useSendMessage('http://api.test', onActiveSessionChange),
    );

    await act(async () => {
      await expect(
        result.current(sessionId, 'codex', undefined, 'do not replay'),
      ).rejects.toMatchObject({
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      });
    });

    const chat = activeChatsStore.getSnapshot()[sessionId]!;
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(chat).toMatchObject({
      status: 'idle',
      conversationId: 'observed-session',
      orchestrationSessionStarted: true,
      messages: [expect.objectContaining({ content: 'do not replay' })],
    });
    expect(assignConversationIdMock).toHaveBeenCalledWith(
      sessionId,
      'observed-session',
    );
    expect(onActiveSessionChange).toHaveBeenCalledWith(sessionId);
    const notice = chat.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain('observed-session');
    expect(notice?.content).toContain('not sent again');
    expect(notice?.action).toBeUndefined();
    // Live foreground execution never enters the offline queue; this outcome
    // keeps session evidence in the chat instead of attempting storage.
  });

  it('does not offer Retry for a detail-less remote indeterminate foreground result', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      Object.assign(new Error('Remote response was ambiguous.'), {
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      }),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await expect(
        result.current(sessionId, 'codex', undefined, 'do not replay remotely'),
      ).rejects.toMatchObject({
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      });
    });

    const notice = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1);
    expect(notice?.content).toContain('may already have started');
    expect(notice?.action).toBeUndefined();
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
  });

  it('latches queued indeterminate evidence before isolating a throwing error observer', async () => {
    outboundQueueMode.useActual = true;
    let entries: unknown;
    _setOutboundQueueStorage({
      getItem: async () => entries,
      setItem: async (_key, next) => {
        entries = next;
      },
      updateItem: async (_key, updater) => {
        entries = updater(entries);
      },
    });
    await outboundDispatch.enqueue({
      clientTurnId: 'observer-safe',
      sessionId,
      agentSlug: 'codex',
      content: 'must not replay',
    });
    const { ForegroundMessageIndeterminateError } = await import(
      '@kontourai/station-sdk/client'
    );
    sendExecutionMessageMock.mockRejectedValue(
      new ForegroundMessageIndeterminateError(409, 'receipt unavailable', {
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
        receipt: {
          commandId: 'command-1',
          threadId: 'observed-session',
          commandType: 'startSession',
          status: 'accepted',
          createdAt: '2026-08-13T00:00:00.000Z',
        },
        receiptStatus: 'unavailable',
        session: {
          threadId: 'observed-session',
          provider: 'codex',
          status: 'running',
          createdAt: '2026-08-13T00:00:00.000Z',
          updatedAt: '2026-08-13T00:00:00.000Z',
        },
      }),
    );
    const observer = vi.fn(() => {
      throw new Error('observer failure');
    });
    const { result } = renderHook(() =>
      useSendMessage('http://api.test', undefined, observer),
    );
    const replay = async (
      turn: QueuedOutboundTurn,
      claim: OutboundDispatchClaim,
    ) => {
      const outcome = await result.current(
        turn.sessionId,
        turn.agentSlug,
        turn.conversationId,
        turn.content,
        turn.attachments,
        turn.ambientContext,
        turn.clientTurnId,
        { skipInMemoryQueueOnBusy: true, dispatch: claim },
      );
      return outcome && typeof outcome === 'object' && 'kind' in outcome
        ? outcome
        : outcome === true
          ? { kind: 'accepted' as const, providerTurnId: 'provider-turn-1' }
          : { kind: 'not-invoked' as const };
    };

    await outboundDispatch.flush(replay);
    await outboundDispatch.flush(replay);

    expect(observer).toHaveBeenCalledTimes(1);
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(await outboundDispatch.snapshot()).toEqual([
      expect.objectContaining({
        clientTurnId: 'observer-safe',
        status: 'may-have-started',
      }),
    ]);
  });

  it('fences an indeterminate replay when its durable settlement write fails, then never sends it again', async () => {
    outboundQueueMode.useActual = true;
    let entries: unknown;
    let updates = 0;
    _setOutboundQueueStorage({
      getItem: async () => entries,
      setItem: async (_key, next) => {
        entries = next;
      },
      updateItem: async (_key, updater) => {
        updates += 1;
        // enqueue, foreign-claim recovery, and dispatch claim succeed. The
        // post-provider indeterminate transition is the first unavailable IO.
        if (updates === 4) throw new Error('IndexedDB unavailable');
        entries = updater(entries);
      },
    });
    await outboundDispatch.enqueue({
      clientTurnId: 'queued-indeterminate',
      sessionId,
      agentSlug: 'codex',
      content: 'may have started',
    });
    const { ForegroundMessageIndeterminateError } = await import(
      '@kontourai/station-sdk/client'
    );
    sendExecutionMessageMock.mockRejectedValue(
      new ForegroundMessageIndeterminateError(
        409,
        'The foreground receipt could not be persisted.',
        {
          code: 'foreground_message_indeterminate',
          outcome: 'indeterminate',
          receipt: {
            commandId: 'command-1',
            threadId: 'observed-session',
            commandType: 'startSession',
            status: 'accepted',
            createdAt: '2026-08-13T00:00:00.000Z',
          },
          receiptStatus: 'unavailable',
          session: {
            threadId: 'observed-session',
            provider: 'codex',
            status: 'running',
            createdAt: '2026-08-13T00:00:00.000Z',
            updatedAt: '2026-08-13T00:00:00.000Z',
          },
        },
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await outboundDispatch.flush(async (turn, claim) => {
        const outcome = await result.current(
          turn.sessionId,
          turn.agentSlug,
          turn.conversationId,
          turn.content,
          turn.attachments,
          turn.ambientContext,
          turn.clientTurnId,
          { skipInMemoryQueueOnBusy: true, dispatch: claim },
        );
        return outcome && typeof outcome === 'object' && 'kind' in outcome
          ? outcome
          : { kind: 'not-invoked' as const };
      });
      await outboundDispatch.flush(async (turn, claim) => {
        const outcome = await result.current(
          turn.sessionId,
          turn.agentSlug,
          turn.conversationId,
          turn.content,
          turn.attachments,
          turn.ambientContext,
          turn.clientTurnId,
          { skipInMemoryQueueOnBusy: true, dispatch: claim },
        );
        return outcome && typeof outcome === 'object' && 'kind' in outcome
          ? outcome
          : { kind: 'not-invoked' as const };
      });
    });

    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      conversationId: 'observed-session',
      orchestrationSessionStarted: true,
      messages: [expect.objectContaining({ content: 'may have started' })],
    });
    expect((entries as { turns: unknown[] }).turns).toEqual([
      expect.objectContaining({
        clientTurnId: 'queued-indeterminate',
        status: 'may-have-started',
      }),
    ]);
  });

  it('never offers Retry after a generic dispatch-claim transport failure', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new TypeError('connection reset'),
    );
    const claim = { indeterminate: vi.fn(async () => 'applied' as const) };
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await expect(
      result.current(
        sessionId,
        'codex',
        undefined,
        'do not replay',
        undefined,
        undefined,
        'claimed-turn',
        { skipInMemoryQueueOnBusy: true, dispatch: claim },
      ),
    ).rejects.toThrow('connection reset');

    expect(claim.indeterminate).toHaveBeenCalledOnce();
    expect(
      activeChatsStore.getSnapshot()[sessionId]?.ephemeralMessages?.at(-1)
        ?.action,
    ).toBeUndefined();
  });

  it('queues a network-level failure without rolling back the optimistic turn', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(new TypeError('offline'));
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'send later');
    });

    expect(enqueueOutboundTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId,
        agentSlug: 'codex',
        content: 'send later',
        clientTurnId: expect.any(String),
      }),
      expect.any(TypeError),
    );
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'queued',
      messages: [expect.objectContaining({ content: 'send later' })],
    });
  });

  // archive#3686. Two things are asserted together on purpose: the COPY
  // differs by cause, and everything else — the durable enqueue, its
  // arguments, the resulting status — is identical. The fix claims queueing
  // behaviour is untouched and only the claim to the user changed; a test that
  // checked copy alone would let a cause-specific enqueue regression through
  //which would lose the message on reload.
  const undeliverableCases = [
    {
      name: 'a send that threw while the browser reports a network',
      onLine: true,
      expected: "Send wasn't confirmed — queued to retry automatically",
      forbidden: /offline/i,
    },
    {
      name: 'a send that threw while the browser reports no network',
      onLine: false,
      expected:
        'Your browser reports no network — queued to retry automatically',
      forbidden: /couldn't reach/i,
    },
  ] as const;

  for (const testCase of undeliverableCases) {
    it(`queues ${testCase.name} identically, and says only what it observed`, async () => {
      // jsdom inherits `onLine` from Navigator.prototype, so cleanup must
      // DELETE the injected own property; a restore-if-present cleanup never
      // runs and leaks the value into later tests.
      Object.defineProperty(window.navigator, 'onLine', {
        configurable: true,
        get: () => testCase.onLine,
      });
      try {
        sendExecutionMessageMock.mockRejectedValueOnce(
          new TypeError('Failed to fetch'),
        );
        const { result } = renderHook(() => useSendMessage('http://api.test'));

        await act(async () => {
          await result.current(sessionId, 'codex', undefined, 'send later');
        });

        // Identical for both causes: the message reaches the durable queue
        // with the same intent.
        expect(enqueueOutboundTurnMock).toHaveBeenCalledWith(
          expect.objectContaining({
            sessionId,
            agentSlug: 'codex',
            content: 'send later',
            clientTurnId: expect.any(String),
          }),
          expect.any(TypeError),
        );
        const chat = activeChatsStore.getSnapshot()[sessionId];
        expect(chat?.status).toBe('queued');
        expect(chat?.messages).toEqual([
          expect.objectContaining({ content: 'send later' }),
        ]);

        // Only this differs.
        const notice = chat?.ephemeralMessages?.at(-1);
        expect(notice?.content).toBe(testCase.expected);
        expect(notice?.content).not.toMatch(testCase.forbidden);
        // The message may already have reached Station: Discard asks first.
        expect(notice?.action?.label).toBe('Discard…');
        expect(notice?.action?.confirm).toBe('unconfirmed-discard');
        // The composer repeats this notice's Discard while a short dock hides
        // the transcript; it finds the notice by this flag, which a send
        // failure (the composer's other repeated line) must not carry.
        expect(notice?.queuedRetry).toBe(true);
        expect(notice?.sendFailure).toBeUndefined();
      } finally {
        delete (window.navigator as { onLine?: unknown }).onLine;
      }
    });
  }

  // A response is proof the address answered, so the send is not undeliverable
  // and must NOT be queued for a retry that cannot help — even while the
  // browser claims to be offline. The draft returns to the composer instead.
  it('does not queue a response-bearing failure, even when the browser claims offline', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });
    try {
      sendExecutionMessageMock.mockRejectedValueOnce(
        new CodedOrchestrationError(401, 'Unauthorized', 'unauthorized'),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));

      await act(async () => {
        await result.current(sessionId, 'codex', undefined, 'send later');
      });

      expect(enqueueOutboundTurnMock).not.toHaveBeenCalled();
      expect(activeChatsStore.getSnapshot()[sessionId]?.status).not.toBe(
        'queued',
      );
      // The user's text is not lost — it goes back to the composer.
      expect(activeChatsStore.getSnapshot()[sessionId]?.input).toBe(
        'send later',
      );
    } finally {
      delete (window.navigator as { onLine?: unknown }).onLine;
    }
  });

  it('awaits the original offline Discard and surfaces durable-delete rejection', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(new TypeError('offline'));
    let rejectDelete!: (error: Error) => void;
    discardOutboundTurnMock.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDelete = reject;
        }),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'send later');
    });
    const discard = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1)?.action?.handler;

    let discardRequest!: Promise<unknown>;
    act(() => {
      discardRequest = Promise.resolve(discard?.());
    });
    expect(activeChatsStore.getSnapshot()[sessionId]?.status).toBe('queued');
    await vi.waitFor(() => {
      expect(rejectDelete).toBeTypeOf('function');
    });

    await act(async () => {
      rejectDelete(new Error('disk full'));
      await discardRequest;
    });
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'error',
      error: 'Discard failed: Try again in a moment.',
    });
  });

  it('gives the words back when neither Station nor this browser can take them', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(new TypeError('offline'));
    enqueueOutboundTurnMock.mockRejectedValueOnce(
      new Error('Persistent outbound queue requires IndexedDB'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'cannot save');
    });

    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'idle',
      input: 'cannot save',
      ephemeralMessages: [
        expect.objectContaining({
          sendFailure: true,
          content: expect.stringMatching(
            /^Not (sent|confirmed)\. .*Your words are back in the box\.$/,
          ),
        }),
      ],
    });
  });

  it.each(['idle', 'sending'] as const)(
    'preserves an explicit steer draft when the conversation is %s and cannot steer',
    async (status) => {
      activeChatsStore.updateChat(sessionId, {
        status,
        orchestrationProvider: 'muse',
        input: 'change direction',
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        expect(
          await result.current(
            sessionId,
            'muse',
            sessionId,
            'change direction',
            undefined,
            undefined,
            undefined,
            { requireSteer: true },
          ),
        ).toBe(false);
      });
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      expect(queueExecutionMessageMock).not.toHaveBeenCalled();
      expect(submitConversationSteerMock).not.toHaveBeenCalled();
      expect(activeChatsStore.getSnapshot()[sessionId]?.input).toBe(
        'change direction',
      );
    },
  );

  it('queues a mid-turn message when the bound adapter cannot steer', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'muse',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'muse', sessionId, 'next');
    });

    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
  });

  // A refused steer is a send that did not go, so the composer repeats it.
  // A steer whose delivery cannot be confirmed is held, not failed (#3127).
  it('a refused steer is a send-failure notice the composer repeats', async () => {
    steerOrchestrationTurnMock.mockResolvedValueOnce({
      outcome: 'no-active-turn',
    });
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      currentSessionId: 'exec-claude-1',
      openTurnId: 'turn-open',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'claude', sessionId, 'course correct');
    });
    const notice = activeChatsStore
      .getSnapshot()
      [sessionId]?.ephemeralMessages?.at(-1);
    expect(notice?.content).toBeTruthy();
    expect(notice?.sendFailure).toBe(true);
  });

  it('holds ACP steering without interrupting a tool or guessing a safe boundary', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'acp',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'opencode', sessionId, 'course correct');
    });
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
  });

  it('#2324 (D4): queues, never steers, while the engine runs a turn of its own', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      currentSessionId: 'exec-claude-1',
      conversationId: 'conversation-p',
      conversationActivity: {
        conversationId: 'conversation-p',
        asOfSequence: 7,
        openTurn: {
          turnId: 'provider:p',
          threadId: 'exec-claude-1',
          startedAt: '2026-09-23T00:00:00.000Z',
          trigger: 'provider',
        },
      },
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'claude', sessionId, 'after it');
    });

    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
  });

  it.each([
    ['a channel answer', 'guide', 400, true],
    ['a different engine', 'codex', 400, false],
    ['a temporary failure', 'guide', 503, false],
  ] as const)(
    'points back to the channel only for a refused reply to a channel answer (%s)',
    async (_label, executionAgentId, status, inChannel) => {
      activeChatsStore.updateChat(sessionId, {
        agentSlug: 'guide',
        executionAgentId,
        conversationId: sessionId,
        input: 'What changed?',
      });
      sendExecutionMessageMock.mockRejectedValueOnce(
        Object.assign(
          new Error(
            'Execution override requires an available receiver-owned default engine Agent',
          ),
          { status, stationEnvelope: true },
        ),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'guide', sessionId, 'What changed?');
      });
      expect(sendExecutionMessageMock).toHaveBeenCalledOnce();
      const chat = activeChatsStore.getSnapshot()[sessionId];
      const message = chat.messages?.at(-1);
      const reason = 'This answer was given in a channel. Reply there.';
      if (inChannel) {
        expect(message?.deliveryNotice).toMatchObject({
          state: 'not-sent',
          description: reason,
          canRetry: false,
        });
        expect(chat.error).toBe(reason);
        expect(message?.action).toBeUndefined();
      } else {
        expect(message?.deliveryNotice?.description).not.toBe(reason);
        expect(message?.action?.label).toBe('Retry');
      }
    },
  );

  it.each(['provider_session_starting', 'provider_turn_in_progress'])(
    'keeps a definitive %s refusal in the composer when Station did not queue it',
    async (code) => {
      sendExecutionMessageMock.mockRejectedValueOnce(
        new CodedOrchestrationError(400, 'Nothing was sent.', code),
      );
      activeChatsStore.updateChat(sessionId, {
        conversationId: 'conversation-race',
        input: 'keep the draft',
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'claude', sessionId, 'keep the draft');
      });
      expect(sendExecutionMessageMock).toHaveBeenCalledWith(
        'http://api.test',
        expect.objectContaining({ whenBusy: 'queue' }),
        expect.any(Object),
      );
      const chat = activeChatsStore.getSnapshot()[sessionId];
      expect(chat.queuedMessages).toEqual([]);
      expect(chat.input).toBe('keep the draft');
      expect(chat.queueDrainSettling).not.toBe(true);
      expect(chat.messages?.at(-1)?.deliveryNotice?.state).toBe('not-sent');
      expect(chat.messages?.at(-1)?.content).toBe('keep the draft');
    },
  );

  it('#2324 review J4: a refused send WITH attachments is not dropped into the text queue — it keeps its attachments and the ordinary error', async () => {
    activeChatsStore.updateChat(sessionId, {
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(
        400,
        'The agent is replying on its own; your message will be sent when it finishes.',
        'provider_turn_in_progress',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'claude', undefined, 'with a file', [
        stagedAttachment,
      ]);
    });
    const chat = activeChatsStore.getSnapshot()[sessionId];
    expect(chat.queuedMessages ?? []).toEqual([]);
    expect(chat).toMatchObject({
      attachments: [stagedAttachment],
      attachmentStages: [stagedSnapshot],
    });
    expect(chat.messages?.at(-1)?.deliveryNotice?.state).toBe('not-sent');
  });

  it('#2324 review J4b: a durable dispatch refused by a provider turn is not also put in the in-memory queue', async () => {
    // Only the drain's settle timer is faked: a conversion would start a
    // drain (popping the head at once), which is what this must not do.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      sendExecutionMessageMock.mockRejectedValueOnce(
        new CodedOrchestrationError(
          400,
          'The agent is replying on its own; your message will be sent when it finishes.',
          'provider_turn_in_progress',
        ),
      );
      const claim = { indeterminate: vi.fn(async () => 'applied' as const) };
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result
          .current(
            sessionId,
            'claude',
            undefined,
            'durable send',
            undefined,
            undefined,
            'claimed-turn',
            { skipInMemoryQueueOnBusy: true, dispatch: claim },
          )
          .catch(() => undefined);
      });
      const chat = activeChatsStore.getSnapshot()[sessionId];
      // The durable claim owns the outcome; the in-memory queue took nothing
      // and started no drain of its own.
      expect(claim.indeterminate).toHaveBeenCalledOnce();
      expect(chat.queuedMessages ?? []).toEqual([]);
      expect(chat.queueDrainSettling).toBeUndefined();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it.each([
    [false, undefined],
    [true, undefined],
    [false, 'continue-interrupted:turn-boundary:1'],
    [true, 'continue-interrupted:turn-boundary:1'],
  ] as const)(
    'queues explicit busy follow-ups but not interrupted continuations (preserve composer: %s, key: %s)',
    async (preserveComposer, turnId) => {
      if (preserveComposer || turnId)
        activeChatsStore.updateChat(sessionId, {
          input: 'My unsent draft',
          attachments: [stagedAttachment],
          attachmentStages: [stagedSnapshot],
        });
      const draft = activeChatsStore.getSnapshot()[sessionId];
      activeChatsStore.updateChat(sessionId, {
        status: 'sending',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        openTurnId: 'turn-open',
        conversationId: sessionId,
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          sessionId,
          'claude',
          sessionId,
          'wait for this turn',
          undefined,
          preserveComposer ? 'Task shaping context' : undefined,
          turnId,
          { queueOnBusy: true, preserveComposer },
        );
      });
      if (turnId) {
        expect(sendExecutionMessageMock).not.toHaveBeenCalled();
        expect(queueExecutionMessageMock).not.toHaveBeenCalled();
      } else
        expect(queueExecutionMessageMock).toHaveBeenCalledWith(
          'http://api.test',
          expect.objectContaining({
            conversationId: sessionId,
            message: 'wait for this turn',
            ...(preserveComposer
              ? { ambientContext: 'Task shaping context' }
              : {}),
            clientTurnId: expect.any(String),
          }),
          expect.any(Object),
        );
      expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
        [],
      );
      expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
      if (preserveComposer || turnId) {
        const state = activeChatsStore.getSnapshot()[sessionId];
        expect(state.input).toBe(draft.input);
        expect(state.attachments).toEqual(draft.attachments);
        expect(state.attachmentStages).toEqual(draft.attachmentStages);
      }
    },
  );

  it.each([false, true])(
    'asks Station to queue if a conversation becomes busy after the local snapshot (composed: %s)',
    async (preserveComposer) => {
      if (preserveComposer)
        activeChatsStore.updateChat(sessionId, {
          input: 'My unsent draft',
          attachments: [stagedAttachment],
          attachmentStages: [stagedSnapshot],
        });
      const draft = activeChatsStore.getSnapshot()[sessionId];
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        conversationId: sessionId,
      });
      sendExecutionMessageMock.mockRejectedValueOnce(
        new ForegroundMessageQueuedError({
          outcome: 'queued',
          conversationId: sessionId,
          clientTurnId: 'race-key',
          entry: {
            conversationId: sessionId,
            clientTurnId: 'race-key',
            kind: 'follow-up',
            state: 'queued',
            message: 'racing follow-up',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        }),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          sessionId,
          'claude',
          sessionId,
          'racing follow-up',
          undefined,
          preserveComposer ? 'Task shaping context' : undefined,
          'race-key',
          { preserveComposer, queueOnBusy: preserveComposer },
        );
      });
      expect(sendExecutionMessageMock).toHaveBeenCalledWith(
        'http://api.test',
        expect.objectContaining({
          message: 'racing follow-up',
          conversationId: sessionId,
          whenBusy: 'queue',
          ...(preserveComposer
            ? { ambientContext: 'Task shaping context' }
            : {}),
        }),
        expect.any(Object),
      );
      expect(queueExecutionMessageMock).not.toHaveBeenCalled();
      expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
        [],
      );
      if (preserveComposer) {
        const state = activeChatsStore.getSnapshot()[sessionId];
        expect(state.input).toBe(draft.input);
        expect(state.attachments).toEqual(draft.attachments);
        expect(state.attachmentStages).toEqual(draft.attachmentStages);
      }
    },
  );

  it.each([
    'started',
    'completed',
    'prior-completed',
    'other-started',
  ] as const)(
    'preserves recorded messages and advanced lifecycle when %s arrives before the queued receipt',
    async (eventOrder) => {
      enableSteerOutbox();
      const { handleTurnStartedEvent, handleTurnCompletedEvent } = await import(
        '../hooks/orchestration/turnHandlers'
      );
      const priorBusy = eventOrder === 'prior-completed';
      activeChatsStore.updateChat(sessionId, {
        status: priorBusy ? 'sending' : 'idle',
        conversationId: sessionId,
        orchestrationStatus: priorBusy ? 'running' : 'idle',
        orchestrationTurnOpen: priorBusy,
        openTurnId: priorBusy ? 'prior-turn' : undefined,
        orchestrationHistoryRevision: 0,
        input: 'My unsent draft',
        attachments: [stagedAttachment],
        attachmentStages: [stagedSnapshot],
      });
      const receipt = queuedReceipt(
        'delayed-queue-key',
        'Task shaping follow-up',
      );
      let releaseReceipt!: () => void;
      const pendingReceipt = new Promise<void>((resolve) => {
        releaseReceipt = resolve;
      });
      if (priorBusy) {
        queueExecutionMessageMock.mockImplementationOnce(async () => {
          await pendingReceipt;
          return receipt;
        });
      } else {
        sendExecutionMessageMock.mockImplementationOnce(async () => {
          await pendingReceipt;
          throw new ForegroundMessageQueuedError(receipt);
        });
      }
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      let sending!: Promise<unknown>;
      act(() => {
        sending = result.current(
          sessionId,
          'claude',
          sessionId,
          'Task shaping follow-up',
          undefined,
          'Task shaping context',
          'delayed-queue-key',
          { preserveComposer: true, queueOnBusy: true },
        );
      });
      await vi.waitFor(() => {
        expect(
          priorBusy ? queueExecutionMessageMock : sendExecutionMessageMock,
        ).toHaveBeenCalledOnce();
      });
      act(() => {
        if (!priorBusy) {
          handleTurnStartedEvent({
            eventId: 'started-before-receipt',
            method: 'turn.started',
            provider: 'claude',
            threadId: sessionId,
            turnId: 'new-turn',
            clientTurnId:
              eventOrder === 'other-started'
                ? 'other-client-key'
                : 'delayed-queue-key',
            prompt:
              eventOrder === 'other-started'
                ? 'Message from another client'
                : 'Task shaping follow-up',
            createdAt: '2026-12-02T00:00:01Z',
          });
        }
        if (eventOrder === 'completed' || priorBusy) {
          handleTurnCompletedEvent('http://api.test', {
            eventId: 'completed-before-receipt',
            method: 'turn.completed',
            provider: 'claude',
            threadId: sessionId,
            turnId: priorBusy ? 'prior-turn' : 'new-turn',
            outputText: 'Completed answer',
            createdAt: '2026-12-02T00:00:02Z',
          });
        }
        activeChatsStore.updateChat(sessionId, {
          input: 'A newer unsent draft',
        });
      });
      await act(async () => {
        releaseReceipt();
        await sending;
      });
      const state = activeChatsStore.getSnapshot()[sessionId];
      const completed = eventOrder === 'completed' || priorBusy;
      const recordedInput = state.messages?.find(
        (message) => message.sourceEventId === 'started-before-receipt',
      );
      if (!priorBusy) {
        expect(recordedInput).toMatchObject({
          role: 'user',
          turnId: 'new-turn',
          content:
            eventOrder === 'other-started'
              ? 'Message from another client'
              : 'Task shaping follow-up',
        });
      }
      expect(state.error).toBeUndefined();
      expect(state).toMatchObject({
        status: completed ? 'idle' : 'sending',
        orchestrationTurnOpen: !completed,
        orchestrationHistoryRevision: completed ? 1 : 0,
        input: 'A newer unsent draft',
        attachments: [stagedAttachment],
        attachmentStages: [stagedSnapshot],
      });
      expect(state.openTurnId).toBe(completed ? undefined : 'new-turn');
      expect(state.pendingClientTurnId).toBeUndefined();
      expect(state.sendAwaitingTurnStart).toBeUndefined();
      expect(state.abortController).toBeUndefined();
      expect(
        state.messages?.filter(
          (message) =>
            message.clientId === 'delayed-queue-key' && !message.turnId,
        ),
      ).toEqual([]);
      if (completed) {
        expect(state.messages).toContainEqual(
          expect.objectContaining({
            role: 'assistant',
            content: 'Completed answer',
            turnId: priorBusy ? 'prior-turn' : 'new-turn',
          }),
        );
      }
    },
  );

  it.each([
    { sameKey: false, firstReceipt: 'foreground' },
    { sameKey: false, firstReceipt: 'follow-up' },
  ] as const)(
    'a queued follow-up preserves the active send through $firstReceipt-first receipts (same key: $sameKey)',
    async ({ sameKey, firstReceipt }) => {
      enableSteerOutbox();
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        conversationId: sessionId,
        input: 'Keep my draft',
        attachments: [stagedAttachment],
        attachmentStages: [stagedSnapshot],
      });
      let releaseForeground!: () => void;
      let releaseFollowUp!: () => void;
      const foregroundReceipt = new Promise<void>((resolve) => {
        releaseForeground = resolve;
      });
      const followUpReceipt = new Promise<void>((resolve) => {
        releaseFollowUp = resolve;
      });
      const foregroundKey = 'overlap-foreground';
      const followUpKey = sameKey ? foregroundKey : 'overlap-follow-up';
      sendExecutionMessageMock.mockImplementationOnce(async () => {
        await foregroundReceipt;
        throw new ForegroundMessageQueuedError(
          queuedReceipt(foregroundKey, 'Foreground message'),
        );
      });
      queueExecutionMessageMock.mockImplementationOnce(async () => {
        await followUpReceipt;
        return queuedReceipt(
          followUpKey,
          sameKey ? 'Foreground message' : 'Task shaping follow-up',
        );
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      let foreground!: Promise<unknown>;
      let followUp!: Promise<unknown>;
      act(() => {
        foreground = result.current(
          sessionId,
          'claude',
          sessionId,
          'Foreground message',
          undefined,
          undefined,
          foregroundKey,
          { preserveComposer: true, queueOnBusy: true },
        );
      });
      await vi.waitFor(() =>
        expect(sendExecutionMessageMock).toHaveBeenCalledOnce(),
      );
      const activeSend = activeChatsStore.getSnapshot()[sessionId];
      act(() => {
        followUp = result.current(
          sessionId,
          'claude',
          sessionId,
          sameKey ? 'Foreground message' : 'Task shaping follow-up',
          undefined,
          undefined,
          followUpKey,
          { preserveComposer: true, queueOnBusy: true },
        );
      });
      await vi.waitFor(() =>
        expect(queueExecutionMessageMock).toHaveBeenCalledOnce(),
      );
      onTestFinished(async () => {
        releaseForeground();
        releaseFollowUp();
        await Promise.all([foreground, followUp]);
      });
      const awaiting = activeChatsStore.getSnapshot()[sessionId];
      expect(awaiting.abortController).toBe(activeSend.abortController);
      expect(awaiting.pendingClientTurnId).toBe(foregroundKey);
      expect(awaiting.durableClientTurnId).toBe(activeSend.durableClientTurnId);
      await act(async () => {
        if (firstReceipt === 'foreground') {
          releaseForeground();
          await foreground;
        } else {
          releaseFollowUp();
          await followUp;
        }
      });
      const between = activeChatsStore.getSnapshot()[sessionId];
      expect(between.status).toBe(
        firstReceipt === 'foreground' ? 'idle' : 'sending',
      );
      expect(between.pendingClientTurnId).toBe(
        firstReceipt === 'foreground' ? undefined : foregroundKey,
      );
      expect(between.abortController).toBe(
        firstReceipt === 'foreground' ? undefined : activeSend.abortController,
      );
      await act(async () => {
        releaseForeground();
        releaseFollowUp();
        await Promise.all([foreground, followUp]);
      });
      const state = activeChatsStore.getSnapshot()[sessionId];
      expect(state).toMatchObject({
        status: 'idle',
        input: 'Keep my draft',
        attachments: [stagedAttachment],
        attachmentStages: [stagedSnapshot],
        messages: [],
      });
      expect(state.pendingClientTurnId).toBeUndefined();
      expect(state.sendAwaitingTurnStart).toBeUndefined();
      expect(state.abortController).toBeUndefined();
      expect(state.error).toBeUndefined();
    },
  );

  it.each(['available', 'failed', 'stalled'] as const)(
    'a duplicate queued send preserves the original without transport when storage is %s',
    async (storageState) => {
      const storage = enableSteerOutbox();
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        conversationId: sessionId,
        input: 'Keep my draft',
      });
      let releaseForeground!: () => void;
      const receipt = new Promise<void>((resolve) => {
        releaseForeground = resolve;
      });
      sendExecutionMessageMock.mockImplementationOnce(async () => {
        await receipt;
        return successReceipt();
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      let foreground!: Promise<unknown>;
      act(() => {
        foreground = result.current(
          sessionId,
          'claude',
          sessionId,
          'Foreground message',
          undefined,
          undefined,
          'duplicate-live-send',
          { preserveComposer: true, queueOnBusy: true },
        );
      });
      onTestFinished(async () => {
        releaseForeground();
        await foreground;
      });
      await vi.waitFor(() =>
        expect(sendExecutionMessageMock).toHaveBeenCalledOnce(),
      );
      const activeSend = activeChatsStore.getSnapshot()[sessionId];
      const durableSend = await outboundDispatch.snapshot();
      let releaseStorage!: () => void;
      const storageReady = new Promise<void>((resolve) => {
        releaseStorage = resolve;
      });
      const updateItem = storage.updateItem;
      const storageWrite = vi.spyOn(storage, 'updateItem');
      if (storageState === 'failed')
        storageWrite.mockRejectedValueOnce(new Error('Storage unavailable'));
      if (storageState === 'stalled')
        storageWrite.mockImplementationOnce(async (key, updater) => {
          await storageReady;
          return updateItem(key, updater);
        });
      onTestFinished(() => {
        storageWrite.mockRestore();
        releaseStorage();
      });
      const admission = vi.fn();
      await act(async () => {
        await result.current(
          sessionId,
          'claude',
          sessionId,
          'Foreground message',
          undefined,
          undefined,
          'duplicate-live-send',
          { preserveComposer: true, queueOnBusy: true, onAdmission: admission },
        );
      });
      storageWrite.mockRestore();
      releaseStorage();
      expect(sendExecutionMessageMock).toHaveBeenCalledOnce();
      expect(queueExecutionMessageMock).not.toHaveBeenCalled();
      expect(admission).toHaveBeenCalledWith('indeterminate');
      const state = activeChatsStore.getSnapshot()[sessionId];
      expect(state).toMatchObject({
        status: 'sending',
        input: 'Keep my draft',
        pendingClientTurnId: 'duplicate-live-send',
        abortController: activeSend.abortController,
        durableClientTurnId: activeSend.durableClientTurnId,
        messages: activeSend.messages,
      });
      expect(await outboundDispatch.snapshot()).toEqual(durableSend);
      await act(async () => {
        releaseForeground();
        await foreground;
      });
      expect(await outboundDispatch.snapshot()).toEqual([]);
    },
  );

  it.each(['claude', 'codex', 'station-agent'] as const)(
    'hands a %s steer to the server inbox with a durable claim',
    async (provider) => {
      enableSteerOutbox();
      activeChatsStore.updateChat(sessionId, {
        status: 'sending',
        orchestrationProvider: provider,
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        openTurnId: 'turn-open',
        conversationId: sessionId,
        streamingMessage: { role: 'assistant', content: 'partial answer' },
      });
      let duringHandoff: unknown;
      submitConversationSteerMock.mockImplementationOnce(async () => {
        duringHandoff = await outboundDispatch.snapshot();
        return { state: 'queued' };
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          sessionId,
          provider,
          sessionId,
          'change direction',
        );
      });
      expect(submitConversationSteerMock).toHaveBeenCalledWith(
        'http://api.test',
        sessionId,
        {
          key: expect.any(String),
          message: 'change direction',
          expectedHead: '["thread",1]',
        },
        expect.any(Object),
      );
      expect(
        activeChatsStore.getSnapshot()[sessionId].streamingMessage?.content,
      ).toBe('partial answer');
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
      expect(duringHandoff).toMatchObject([
        {
          status: 'invoking',
          inboxSteerHead: '["thread",1]',
          content: 'change direction',
        },
      ]);
      expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
        [],
      );
    },
  );

  it('keeps steering in the composer until the conversation identity is known', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
      conversationId: undefined,
      input: 'keep until identified',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'claude',
        undefined,
        'keep until identified',
      );
    });
    expect(readConversationInboxHeadMock).not.toHaveBeenCalled();
    expect(submitConversationSteerMock).not.toHaveBeenCalled();
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId].input).toBe(
      'keep until identified',
    );
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
  });

  it('keeps an unanswered inbox steer in the outbox for inbox reconciliation', async () => {
    enableSteerOutbox();
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
      conversationId: sessionId,
    });
    submitConversationSteerMock.mockRejectedValueOnce(
      new TypeError('response lost'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'claude', sessionId, 'uncertain steer');
    });
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
    expect(await outboundDispatch.snapshot()).toMatchObject([
      {
        status: 'invoking',
        inboxSteerHead: '["thread",1]',
        content: 'uncertain steer',
      },
    ]);
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
  });

  it('keeps an offline steer with the last observed head for later inbox handoff', async () => {
    enableSteerOutbox();
    accountPreferenceFixture.requestScope = {
      apiBase: 'http://api.test',
      authorityKey: 'authority-1',
      isCurrent: () => true,
    };
    sessionCache.setQueryData(
      [
        'conversation-inbox',
        'http://api.test',
        'authority-1',
        sessionId,
        'head',
      ],
      '["thread",7]',
    );
    readConversationInboxHeadMock.mockRejectedValueOnce(
      new TypeError('offline'),
    );
    submitConversationSteerMock.mockRejectedValueOnce(new TypeError('offline'));
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
      conversationId: sessionId,
      input: 'offline steer',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'claude', sessionId, 'offline steer');
    });
    expect(await outboundDispatch.snapshot()).toMatchObject([
      {
        status: 'invoking',
        inboxSteerHead: '["thread",7]',
        content: 'offline steer',
      },
    ]);
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
  });

  it('records an offline steer but does not submit while authority is unverified', async () => {
    enableSteerOutbox();
    authorityFixture.status = 'unverified';
    accountPreferenceFixture.requestScope = {
      apiBase: 'http://api.test',
      authorityKey: 'authority-1',
      isCurrent: () => true,
    };
    sessionCache.setQueryData(
      [
        'conversation-inbox',
        'http://api.test',
        'authority-1',
        sessionId,
        'head',
      ],
      '["thread",7]',
    );
    readConversationInboxHeadMock.mockRejectedValueOnce(
      new TypeError('offline'),
    );
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
      conversationId: sessionId,
      input: 'offline steer',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'claude', sessionId, 'offline steer');
    });
    expect(submitConversationSteerMock).not.toHaveBeenCalled();
    expect(await outboundDispatch.snapshot()).toMatchObject([
      { status: 'invoking', inboxSteerHead: '["thread",7]' },
    ]);
  });

  it('does not submit a steer when its authority changes during the head read', async () => {
    enableSteerOutbox();
    let current = true;
    let resolveHead!: (head: string) => void;
    accountPreferenceFixture.requestScope = {
      apiBase: 'http://api.test',
      authorityKey: 'authority-1',
      isCurrent: () => current,
    };
    readConversationInboxHeadMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHead = resolve;
        }),
    );
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
      conversationId: sessionId,
      input: 'keep this',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current(sessionId, 'claude', sessionId, 'keep this');
      await Promise.resolve();
    });
    current = false;
    await act(async () => {
      resolveHead('["thread",1]');
      await pending;
    });
    expect(submitConversationSteerMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId].input).toBe('keep this');
    expect(await outboundDispatch.snapshot()).toEqual([]);
  });

  it('keeps a steer in the composer when durable outbox storage is unavailable', async () => {
    _setOutboundQueueStorage({
      getItem: async () => {
        throw new Error('storage unavailable');
      },
      setItem: async () => {
        throw new Error('storage unavailable');
      },
      updateItem: async () => {
        throw new Error('storage unavailable');
      },
    });
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
      conversationId: sessionId,
      input: 'keep this draft',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'claude', sessionId, 'keep this draft');
    });
    expect(submitConversationSteerMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId].input).toBe(
      'keep this draft',
    );
  });

  it.each([
    'inbox_stale_head',
    'inbox_key_conflict',
    'client_turn_input_conflict',
  ])('returns a definitive %s steer refusal to the composer', async (code) => {
    enableSteerOutbox();
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
      conversationId: sessionId,
      input: 'review this',
    });
    submitConversationSteerMock.mockRejectedValueOnce(
      new CodedOrchestrationError(409, 'changed', code),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId, 'claude', sessionId, 'review this');
    });
    expect(activeChatsStore.getSnapshot()[sessionId].input).toBe('review this');
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
    expect(await outboundDispatch.snapshot()).toEqual([]);
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
  });

  it.each([
    ['', 'review this'],
    ['typed meanwhile', 'review this\n\ntyped meanwhile'],
  ])(
    "a steer refused because a part is somebody else's says why; with “%s” in the box nothing is lost",
    async (typed, left) => {
      enableSteerOutbox();
      activeChatsStore.updateChat(sessionId, {
        status: 'sending',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        openTurnId: 'turn-open',
        conversationId: sessionId,
        input: 'review this',
      });
      const words =
        'Somebody else started all or part of this chat, so you can’t write in it. Start a new one instead.';
      submitConversationSteerMock.mockImplementationOnce(async () => {
        if (typed) activeChatsStore.updateChat(sessionId, { input: typed });
        throw new CodedOrchestrationError(
          403,
          words,
          'chat-part-somebody-elses',
        );
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'claude', sessionId, 'review this');
      });
      const state = activeChatsStore.getSnapshot()[sessionId];
      expect(state.input).toBe(left);
      expect(state.ephemeralMessages?.at(-1)?.content).toBe(words);
      expect(await outboundDispatch.snapshot()).toEqual([]);
    },
  );

  it.each(['lost response', 'mismatched inner identity'])(
    'keeps a busy follow-up in the outbox after a %s',
    async (failure) => {
      enableSteerOutbox();
      const controller = new AbortController();
      const streamingMessage = {
        role: 'assistant' as const,
        content: 'Partial foreground answer',
      };
      activeChatsStore.updateChat(sessionId, {
        status: 'sending',
        conversationId: sessionId,
        abortController: controller,
        pendingClientTurnId: 'foreground-key',
        sendAwaitingTurnStart: true,
        streamingMessage,
      });
      if (failure === 'lost response') {
        queueExecutionMessageMock.mockRejectedValueOnce(
          new TypeError('offline'),
        );
      } else {
        queueExecutionMessageMock.mockResolvedValueOnce({
          outcome: 'queued',
          conversationId: sessionId,
          clientTurnId: 'offline-key',
          entry: { conversationId: sessionId, clientTurnId: 'other-message' },
        });
      }
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          sessionId,
          'claude',
          sessionId,
          'offline follow-up',
          undefined,
          undefined,
          'offline-key',
          { queueOnBusy: true },
        );
      });
      expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
        [],
      );
      const state = activeChatsStore.getSnapshot()[sessionId];
      expect(state.status).toBe('sending');
      expect(state.abortController).toBe(controller);
      expect(state.pendingClientTurnId).toBe('foreground-key');
      expect(state.sendAwaitingTurnStart).toBe(true);
      expect(state.streamingMessage).toBe(streamingMessage);
      expect(await outboundDispatch.snapshot()).toContainEqual(
        expect.objectContaining({
          clientTurnId: 'offline-key',
          content: 'offline follow-up',
          status: 'invoking',
        }),
      );
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    },
  );

  it('uses the started receipt when the busy turn ends before the request', async () => {
    const controller = new AbortController();
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      conversationId: sessionId,
      abortController: controller,
      pendingClientTurnId: 'foreground-key',
      sendAwaitingTurnStart: true,
    });
    queueExecutionMessageMock.mockResolvedValueOnce({
      outcome: 'started',
      receipt: successReceipt(),
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'claude',
        sessionId,
        'start now',
        undefined,
        undefined,
        undefined,
        { queueOnBusy: true },
      );
    });
    expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'sending',
      pendingClientTurnId: 'foreground-key',
      sendAwaitingTurnStart: true,
    });
    expect(activeChatsStore.getSnapshot()[sessionId].abortController).toBe(
      controller,
    );
  });

  it('a refused follow-up leaves the active send and partial answer intact', async () => {
    enableSteerOutbox();
    const controller = new AbortController();
    const streamingMessage = {
      role: 'assistant' as const,
      content: 'Partial foreground answer',
    };
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      conversationId: sessionId,
      abortController: controller,
      pendingClientTurnId: 'foreground-key',
      sendAwaitingTurnStart: true,
      streamingMessage,
      input: 'Keep this draft',
    });
    queueExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(409, 'Follow-up refused', 'send_refused'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'claude',
        sessionId,
        'Task shaping follow-up',
        undefined,
        undefined,
        'refused-follow-up',
        { preserveComposer: true, queueOnBusy: true },
      );
    });
    const state = activeChatsStore.getSnapshot()[sessionId];
    expect(state).toMatchObject({
      status: 'sending',
      pendingClientTurnId: 'foreground-key',
      sendAwaitingTurnStart: true,
      input: 'Keep this draft',
    });
    expect(state.abortController).toBe(controller);
    expect(state.streamingMessage).toBe(streamingMessage);
    expect(state.error).toBeUndefined();
    expect(state.messages).toContainEqual(
      expect.objectContaining({
        clientId: 'refused-follow-up',
        content: 'Task shaping follow-up',
        deliveryNotice: expect.objectContaining({ state: 'not-sent' }),
      }),
    );
    expect(await outboundDispatch.snapshot()).toEqual([]);
  });

  it('a full-access refusal for a follow-up preserves the active turn notices', async () => {
    enableSteerOutbox();
    const controller = new AbortController();
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      conversationId: sessionId,
      abortController: controller,
      pendingClientTurnId: 'foreground-key',
      sendAwaitingTurnStart: true,
      input: 'Keep this draft',
      ephemeralMessages: [{ role: 'system', content: 'Foreground notice' }],
    });
    queueExecutionMessageMock.mockRejectedValueOnce(
      new CodedOrchestrationError(
        403,
        'Full access was not applied.',
        'approval-full-access-not-granted',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        sessionId,
        'claude',
        sessionId,
        'Task shaping follow-up',
        undefined,
        undefined,
        'refused-access-follow-up',
        { preserveComposer: true, queueOnBusy: true },
      );
    });
    const state = activeChatsStore.getSnapshot()[sessionId];
    expect(state).toMatchObject({
      status: 'sending',
      abortController: controller,
      pendingClientTurnId: 'foreground-key',
      sendAwaitingTurnStart: true,
      input: 'Keep this draft',
    });
    expect(state.ephemeralMessages).toContainEqual(
      expect.objectContaining({ content: 'Foreground notice' }),
    );
    expect(state.ephemeralMessages).toContainEqual(
      expect.objectContaining({ fullAccessRefusal: expect.any(Object) }),
    );
    expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
  });

  it('Stop keeps its active-send target while a distinct follow-up awaits admission', async () => {
    enableSteerOutbox();
    const controller = new AbortController();
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      conversationId: sessionId,
      currentSessionId: sessionId,
      abortController: controller,
      pendingClientTurnId: 'foreground-key',
      sendAwaitingTurnStart: true,
    });
    let releaseReceipt!: () => void;
    const pendingReceipt = new Promise<void>((resolve) => {
      releaseReceipt = resolve;
    });
    let followUpSignal: AbortSignal | undefined;
    queueExecutionMessageMock.mockImplementationOnce(
      async (_apiBase, _input, options) => {
        followUpSignal = options.signal;
        await pendingReceipt;
        return queuedReceipt('waiting-follow-up', 'Task shaping follow-up');
      },
    );
    const { result } = renderHook(() => ({
      send: useSendMessage('http://api.test'),
      cancel: useCancelMessage('http://api.test'),
    }));
    let sending!: Promise<unknown>;
    act(() => {
      sending = result.current.send(
        sessionId,
        'claude',
        sessionId,
        'Task shaping follow-up',
        undefined,
        undefined,
        'waiting-follow-up',
        { preserveComposer: true, queueOnBusy: true },
      );
    });
    await vi.waitFor(() =>
      expect(queueExecutionMessageMock).toHaveBeenCalledOnce(),
    );
    onTestFinished(async () => {
      releaseReceipt();
      await sending;
    });
    await act(async () => {
      await result.current.cancel(sessionId);
    });
    expect(interruptOrchestrationTurnMock).toHaveBeenCalledWith({
      threadId: sessionId,
      clientTurnId: 'foreground-key',
      apiBase: 'http://api.test',
    });
    expect(controller.signal.aborted).toBe(true);
    expect(followUpSignal?.aborted).toBe(false);
    await act(async () => {
      releaseReceipt();
      await sending;
    });
    const state = activeChatsStore.getSnapshot()[sessionId];
    expect(state.status).toBe('idle');
    expect(state.abortController).toBeUndefined();
    expect(state.error).toBeUndefined();
    expect(await outboundDispatch.snapshot()).toEqual([]);
  });

  it('retains a busy attachment message in the composer rather than queueing only its text', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'claude', sessionId, 'with file', [
        stagedAttachment,
      ]);
    });

    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId].queuedMessages).toEqual(
      [],
    );
    expect(
      activeChatsStore.getSnapshot()[sessionId].ephemeralMessages?.at(-1)
        ?.content,
    ).toContain('still in the composer');
  });

  /**
   * archive#1146: nothing else invalidates `['orchestration-sessions']` on
   * this path, and `staleTime` alone never triggers a refetch — measured
   * live, a dock whose session list was fetched before the session existed
   * stayed on its stale value for 120s of polling. Without this the chat
   * dock's directory label only becomes true on the next full page load.
   */
  it('invalidates session and conversation inventories once a session has been started', async () => {
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', undefined, 'hello');
    });

    expect(invalidateMock).toHaveBeenCalledWith(['orchestration-sessions']);
    expect(invalidateMock).toHaveBeenCalledWith(['conversation-inventory']);
  });

  it('does not re-invalidate the session list when the same execution Session remains current', async () => {
    activeChatsStore.updateChat(sessionId, {
      orchestrationSessionStarted: true,
      currentSessionId: sessionId,
    });

    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', sessionId, 'hello again');
    });

    expect(invalidateMock).not.toHaveBeenCalledWith(['orchestration-sessions']);
    expect(invalidateMock).not.toHaveBeenCalledWith(['conversation-inventory']);
  });

  // #2310 review H1: opening a Draft marks the chat started with its
  // session current, so neither condition above fires on the first send. The
  // cached list still says Draft, and without a re-read every surface keeps
  // reading "nothing was ever sent" after the turn completes.
  it('invalidates the session list when the cached summary still calls the conversation a Draft', async () => {
    activeChatsStore.updateChat(sessionId, {
      orchestrationSessionStarted: true,
      currentSessionId: sessionId,
    });
    accountPreferenceFixture.requestScope = {
      apiBase: 'http://api.test',
      authorityKey: 'first-send',
      isCurrent: () => true,
    };
    sessionCache.setQueryData(
      ['orchestration-sessions', 'http://api.test', 'first-send'],
      [{ threadId: sessionId, draft: true }],
    );
    try {
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'codex', sessionId, 'first message');
      });
    } finally {
      sessionCache.clear();
    }

    expect(invalidateMock).toHaveBeenCalledWith(['orchestration-sessions']);
  });

  // #2310 review F4: a Failed row whose only failure is that its sends did
  // not take is stale the moment a retry is accepted.
  it('invalidates the session list when the cached summary is a first-send failure', async () => {
    activeChatsStore.updateChat(sessionId, {
      orchestrationSessionStarted: true,
      currentSessionId: sessionId,
    });
    accountPreferenceFixture.requestScope = {
      apiBase: 'http://api.test',
      authorityKey: 'first-send',
      isCurrent: () => true,
    };
    sessionCache.setQueryData(
      ['orchestration-sessions', 'http://api.test', 'first-send'],
      [
        {
          threadId: sessionId,
          draft: false,
          lifecycleState: 'queued',
          terminalAttribution: {
            kind: 'send_refused',
            detail: 'Station refused the send before it started.',
          },
        },
      ],
    );
    try {
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'codex', sessionId, 'retry');
      });
    } finally {
      sessionCache.clear();
    }

    expect(invalidateMock).toHaveBeenCalledWith(['orchestration-sessions']);
  });

  it('does not invalidate for a cached summary that is not a Draft', async () => {
    activeChatsStore.updateChat(sessionId, {
      orchestrationSessionStarted: true,
      currentSessionId: sessionId,
    });
    accountPreferenceFixture.requestScope = {
      apiBase: 'http://api.test',
      authorityKey: 'first-send',
      isCurrent: () => true,
    };
    sessionCache.setQueryData(
      ['orchestration-sessions', 'http://api.test', 'first-send'],
      [{ threadId: sessionId, draft: false }],
    );
    sessionCache.setQueryData(
      ['orchestration-sessions', 'http://api.test', 'other-person'],
      [{ threadId: sessionId, draft: true }],
    );
    try {
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'codex', sessionId, 'next message');
      });
    } finally {
      sessionCache.clear();
    }

    expect(invalidateMock).not.toHaveBeenCalledWith(['orchestration-sessions']);
  });

  it('invalidates inventories when a continuation child becomes the current execution Session', async () => {
    activeChatsStore.updateChat(sessionId, {
      orchestrationSessionStarted: true,
      currentSessionId: sessionId,
    });
    sendExecutionMessageMock.mockResolvedValueOnce({
      ...successReceipt(),
      sessionId: `${sessionId}:session:child-1`,
    });

    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId, 'codex', sessionId, 'continue');
    });

    expect(activeChatsStore.getSnapshot()[sessionId]?.currentSessionId).toBe(
      `${sessionId}:session:child-1`,
    );
    expect(invalidateMock).toHaveBeenCalledWith(['orchestration-sessions']);
    expect(invalidateMock).toHaveBeenCalledWith(['conversation-inventory']);
  });

  it('does not put a durable replay into the legacy in-memory busy queue', async () => {
    activeChatsStore.updateChat(sessionId, { status: 'sending' });
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(
        sessionId,
        'codex',
        undefined,
        'durable replay only',
        undefined,
        undefined,
        'existing-turn-id',
        { skipInMemoryQueueOnBusy: true },
      );
    });

    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId]?.queuedMessages).toEqual(
      [],
    );
  });

  it('hands a durable replay to the busy conversation inbox once and retires its browser row', async () => {
    outboundQueueMode.useActual = true;
    let entries: unknown;
    _setOutboundQueueStorage({
      getItem: async () => entries,
      setItem: async (_key, next) => {
        entries = next;
      },
      updateItem: async (_key, updater) => {
        entries = updater(entries);
      },
    });
    try {
      await outboundDispatch.enqueue({
        clientTurnId: 'waits-for-the-turn',
        sessionId,
        agentSlug: 'codex',
        content: 'after the running turn',
      });
      activeChatsStore.updateChat(sessionId, {
        status: 'sending',
        conversationId: sessionId,
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      const replay = async (
        turn: QueuedOutboundTurn,
        claim: OutboundDispatchClaim,
      ) => {
        const outcome = await result.current(
          turn.sessionId,
          turn.agentSlug,
          turn.conversationId,
          turn.content,
          turn.attachments,
          turn.ambientContext,
          turn.clientTurnId,
          { skipInMemoryQueueOnBusy: true, dispatch: claim },
        );
        return outcome && typeof outcome === 'object' && 'kind' in outcome
          ? outcome
          : { kind: 'not-invoked' as const };
      };
      await act(async () => {
        await outboundDispatch.flush(replay);
        await outboundDispatch.flush(replay);
      });
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
      expect(queueExecutionMessageMock).toHaveBeenCalledWith(
        'http://api.test',
        expect.objectContaining({
          conversationId: sessionId,
          clientTurnId: 'waits-for-the-turn',
          message: 'after the running turn',
        }),
        expect.any(Object),
      );
      expect(await outboundDispatch.snapshot()).toEqual([]);
    } finally {
      outboundQueueMode.useActual = false;
    }
  });

  it('does not steer a durable replay into the open Claude turn', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      orchestrationProvider: 'claude',
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      openTurnId: 'turn-open',
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));

    await act(async () => {
      await result.current(
        sessionId,
        'claude',
        undefined,
        'durable replay only',
        undefined,
        undefined,
        'existing-turn-id',
        { skipInMemoryQueueOnBusy: true },
      );
    });

    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[sessionId]?.queuedMessages).toEqual(
      [],
    );
  });

  describe('#2309: busy, steer and the send window come from the server record', () => {
    const openRecord = (conversationId: string, turnId = 'server-turn') => ({
      conversationId,
      asOfSequence: 10,
      openTurn: {
        turnId,
        threadId: `${conversationId}:child`,
        startedAt: '2026-09-22T18:55:25.000Z',
      },
    });

    it('submits to the server inbox when the record shows a child turn open', async () => {
      enableSteerOutbox();
      const conv = 'claude:steer-record-conv';
      submitConversationSteerMock.mockResolvedValueOnce({ state: 'queued' });
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        conversationId: conv,
        currentSessionId: 'stale-root',
        openTurnId: 'stale-local-turn',
        conversationActivity: openRecord(conv),
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'claude', sessionId, 'steer me');
      });
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      expect(submitConversationSteerMock).toHaveBeenCalledWith(
        'http://api.test',
        conv,
        {
          key: expect.any(String),
          message: 'steer me',
          expectedHead: '["thread",1]',
        },
        expect.any(Object),
      );
      expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    });

    it('queues behind a turn only the record knows about (another device, local status idle)', async () => {
      const conv = 'claude:queue-record-conv';
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        conversationId: conv,
        conversationActivity: openRecord(conv),
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          sessionId,
          'claude',
          sessionId,
          'after that turn',
          undefined,
          undefined,
          undefined,
          { queueOnBusy: true },
        );
      });
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
      expect(queueExecutionMessageMock).toHaveBeenCalledOnce();
      expect(activeChatsStore.getSnapshot()[sessionId]?.queuedMessages).toEqual(
        [],
      );
    });

    it('a stale status sending outside the send window, with a closed record, does not block a new send', async () => {
      const conv = 'claude:stale-sending-conv';
      activeChatsStore.updateChat(sessionId, {
        status: 'sending',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        conversationId: conv,
        conversationActivity: { conversationId: conv, asOfSequence: 20 },
      });
      // Premise: the window flag is not set.
      expect(
        activeChatsStore.getSnapshot()[sessionId]?.sendAwaitingTurnStart,
      ).toBeUndefined();
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(sessionId, 'claude', sessionId, 'fresh turn');
      });
      expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
      expect(activeChatsStore.getSnapshot()[sessionId]?.queuedMessages).toEqual(
        [],
      );
    });

    it('a real send opens the window: the turn is in flight before the server opens it, and the record opening it closes the window', async () => {
      const conv = 'claude:window-send-conv';
      let resolveDispatch: (value: unknown) => void = () => {};
      sendExecutionMessageMock.mockImplementationOnce(
        () => new Promise((resolve) => (resolveDispatch = resolve)),
      );
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        conversationId: conv,
        conversationActivity: { conversationId: conv, asOfSequence: 30 },
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      let pending: Promise<unknown> = Promise.resolve();
      await act(async () => {
        pending = result.current(sessionId, 'claude', sessionId, 'go');
        await Promise.resolve();
      });
      const during = activeChatsStore.getSnapshot()[sessionId];
      expect(during?.sendAwaitingTurnStart).toBe(true);
      expect(isTurnInFlight(during)).toBe(true);

      act(() =>
        activeChatsStore.applyConversationActivity({
          ...openRecord(conv, 'turn-from-this-send'),
          asOfSequence: 31,
        }),
      );
      expect(
        activeChatsStore.getSnapshot()[sessionId]?.sendAwaitingTurnStart,
      ).toBeUndefined();
      expect(isTurnInFlight(activeChatsStore.getSnapshot()[sessionId])).toBe(
        true,
      );
      await act(async () => {
        resolveDispatch(successReceipt(conv));
        await pending;
      });
    });

    it('a send right after a settled Stop stays in flight while the record still names the stopped turn (review F3)', async () => {
      const conv = 'claude:after-stop-conv';
      let resolveDispatch: (value: unknown) => void = () => {};
      sendExecutionMessageMock.mockImplementationOnce(
        () => new Promise((resolve) => (resolveDispatch = resolve)),
      );
      // The Stop receipt settled turn T1; its turn.aborted has not landed, so
      // the record still shows T1 open.
      activeChatsStore.updateChat(sessionId, {
        status: 'idle',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        conversationId: conv,
        conversationActivity: openRecord(conv, 'T1'),
        stopSettledTurnId: 'T1',
      });
      expect(isTurnInFlight(activeChatsStore.getSnapshot()[sessionId])).toBe(
        false,
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      let pending: Promise<unknown> = Promise.resolve();
      await act(async () => {
        pending = result.current(sessionId, 'claude', sessionId, 'next');
        await Promise.resolve();
      });
      // A new turn, not a steer into the stopped one...
      expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
      // ...and in flight, so a second Enter queues instead of dispatching.
      const during = activeChatsStore.getSnapshot()[sessionId];
      expect(during?.sendAwaitingTurnStart).toBe(true);
      expect(isTurnInFlight(during)).toBe(true);
      await act(async () => {
        resolveDispatch(successReceipt(conv));
        await pending;
      });
    });
  });
});

describe('useCancelMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    interruptOrchestrationTurnMock.mockReset();
    interruptOrchestrationTurnMock.mockResolvedValue(cooperativeStop);
    activeChatsStore.initChat(sessionId, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'New chat',
      conversationId: 'server-thread-1',
    });
    const controller = new AbortController();
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      abortController: controller,
    });
  });

  afterEach(() => {
    activeChatsStore.removeChat(sessionId);
    // Server activity survives closing a chat and is reused when it reopens.
    activeChatsStore.clearAllConversationActivity();
  });

  it('interrupts the server turn before aborting the local stream', async () => {
    const { result } = renderHook(() => useCancelMessage('http://api.test'));
    const controller = activeChatsStore.getSnapshot()[sessionId]
      ?.abortController as AbortController;

    await act(async () => {
      await result.current(sessionId);
    });

    expect(interruptOrchestrationTurnMock).toHaveBeenCalledWith({
      threadId: 'server-thread-1',
      apiBase: 'http://api.test',
    });
    expect(controller.signal.aborted).toBe(true);
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'idle',
      abortController: undefined,
      stopPending: false,
    });
  });

  it('keeps a successful Stop out of the send-failure projection when abort releases the foreground request (#898)', async () => {
    activeChatsStore.updateChat(sessionId, {
      status: 'idle',
      abortController: undefined,
    });
    sendExecutionMessageMock.mockImplementationOnce(
      (_base: string, _input: unknown, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    const { result } = renderHook(() => ({
      send: useSendMessage('http://api.test'),
      cancel: useCancelMessage('http://api.test'),
    }));

    let send: Promise<unknown> | undefined;
    await act(async () => {
      send = result.current.send(
        sessionId,
        'codex',
        'server-thread-1',
        'please stop this turn',
      );
      await vi.waitFor(() =>
        expect(sendExecutionMessageMock).toHaveBeenCalledOnce(),
      );
    });

    let outcome: StopTurnOutcome | undefined;
    await act(async () => {
      outcome = await result.current.cancel(sessionId);
      await send;
    });

    expect(outcome).toEqual({ kind: 'settled', result: cooperativeStop });
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'idle',
      stopPending: false,
      abortController: undefined,
    });
    expect(activeChatsStore.getSnapshot()[sessionId]?.error).toBeUndefined();
    expect(clearEphemeralMessagesMock).not.toHaveBeenCalled();
    expect(addEphemeralMessageMock).not.toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        content: expect.stringContaining('An unknown error occurred'),
      }),
    );
  });

  it('does not attach a delayed Stop failure or idle write to a replacement execution', async () => {
    let deny!: (error: Error) => void;
    interruptOrchestrationTurnMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          deny = reject;
        }),
    );
    activeChatsStore.updateChat(sessionId, {
      currentSessionId: 'old-session',
      openTurnId: 'old-turn',
    });
    const { result } = renderHook(() => useCancelMessage('http://api.test'));
    let stopped!: Promise<StopTurnOutcome>;
    await act(async () => {
      stopped = result.current(sessionId);
      await Promise.resolve();
    });
    activeChatsStore.updateChat(sessionId, {
      currentSessionId: 'new-session',
      openTurnId: 'new-turn',
      status: 'sending',
      orchestrationTurnOpen: true,
    });
    let outcome: StopTurnOutcome | undefined;
    await act(async () => {
      deny(new Error('connect ECONNREFUSED 127.0.0.1:3141'));
      outcome = await stopped;
    });
    expect(outcome).toEqual({ kind: 'not-running' });
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      currentSessionId: 'new-session',
      openTurnId: 'new-turn',
      status: 'sending',
      orchestrationTurnOpen: true,
      stopPending: false,
    });
  });

  it('interrupts the receipted continuation Session instead of the conversation root', async () => {
    activeChatsStore.updateChat(sessionId, {
      currentSessionId: 'server-thread-1:session:child-2',
    });
    const { result } = renderHook(() => useCancelMessage('http://api.test'));

    await act(async () => {
      await result.current(sessionId);
    });

    expect(interruptOrchestrationTurnMock).toHaveBeenCalledWith({
      threadId: 'server-thread-1:session:child-2',
      apiBase: 'http://api.test',
    });
  });

  // the interrupt used to be awaited with no
  // try/finally, so any rejection — a refused connection, a 500, a forced
  // teardown that threw — left the browser stream un-aborted and the composer
  // pinned at `sending` forever, with no failure surfaced at all.
  it('releases the local stream and reports a failure when the interrupt provably never left the browser', async () => {
    interruptOrchestrationTurnMock.mockRejectedValueOnce(
      new Error('connect ECONNREFUSED 127.0.0.1:3141'),
    );
    const { result } = renderHook(() => useCancelMessage('http://api.test'));
    const controller = activeChatsStore.getSnapshot()[sessionId]
      ?.abortController as AbortController;

    let outcome: StopTurnOutcome | undefined;
    await act(async () => {
      outcome = await result.current(sessionId);
    });

    expect(outcome).toEqual({
      kind: 'failed',
      reason: 'Try again in a moment.',
    });
    expect(describeStopTurnOutcome(outcome as StopTurnOutcome)).toContain(
      'Stop failed',
    );
    expect(controller.signal.aborted).toBe(true);
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'idle',
      abortController: undefined,
      stopPending: false,
    });
  });

  // A POST that timed out may already have interrupted the turn. Reporting it
  // as a failure would be a claim about the engine this client cannot make.
  it('reports an unanswered interrupt as indeterminate, not failed', async () => {
    interruptOrchestrationTurnMock.mockRejectedValueOnce(
      Object.assign(new Error('The request timed out.'), {
        name: 'StationRequestTimeoutError',
      }),
    );
    const { result } = renderHook(() => useCancelMessage('http://api.test'));
    const controller = activeChatsStore.getSnapshot()[sessionId]
      ?.abortController as AbortController;

    let outcome: StopTurnOutcome | undefined;
    await act(async () => {
      outcome = await result.current(sessionId);
    });

    expect(outcome?.kind).toBe('indeterminate');
    expect(describeStopTurnOutcome(outcome as StopTurnOutcome)).toContain(
      'Stop requested — waiting for the engine',
    );
    expect(controller.signal.aborted).toBe(true);
    expect(activeChatsStore.getSnapshot()[sessionId]?.status).toBe('idle');
  });

  it.each(['cooperative', 'forced'] as const)(
    'a %s receipt leaves the end of the tracked reply to its transcript',
    async (outcome) => {
      activeChatsStore.updateChat(sessionId, { openTurnId: 'turn-1' });
      interruptOrchestrationTurnMock.mockResolvedValueOnce({
        ...cooperativeStop,
        outcome,
      });
      const { result } = renderHook(() => useCancelMessage('http://api.test'));
      let receipt!: StopTurnOutcome;
      await act(async () => {
        receipt = await result.current(sessionId);
      });
      const tracked = activeChatsStore.getSnapshot()[sessionId]?.stoppingTurnId;
      expect(tracked).toBe('turn-1');
      expect(describeStopTurnOutcome(receipt, tracked)).toBeUndefined();
      expect(describeStopTurnOutcome(receipt, 'other')).toMatch(/^Stopped/);
    },
  );

  it('keeps only the stopped reply pending across the receipt and the closed activity record', async () => {
    const record = { conversationId: 'server-thread-1', asOfSequence: 1 };
    const openTurn = {
      turnId: 'turn-1',
      threadId: 'server-thread-1',
      startedAt: '2026-12-26T12:00:00Z',
    };
    activeChatsStore.updateChat(sessionId, {
      conversationActivity: { ...record, openTurn },
    });
    const { result } = renderHook(() => useCancelMessage('http://api.test'));
    await act(async () => {
      await result.current(sessionId);
    });
    const stopped = () =>
      activeChatsStore.getSnapshot()[sessionId]?.stoppingTurnId;
    expect(stopped()).toBe('turn-1');
    activeChatsStore.updateChat(sessionId, {
      conversationActivity: { ...record, asOfSequence: 2 },
    });
    expect(stopped()).toBe('turn-1');
    activeChatsStore.updateChat(sessionId, {
      conversationActivity: {
        ...record,
        asOfSequence: 3,
        openTurn: { ...openTurn, turnId: 'turn-2' },
      },
    });
    expect(stopped()).toBeUndefined();
  });

  // The hang: while the request is outstanding the composer must show a
  // pending state and refuse a second press, then release when it settles.
  it('marks the stop pending while the request is outstanding and refuses a second press', async () => {
    let settle: (value: unknown) => void = () => {};
    interruptOrchestrationTurnMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const { result } = renderHook(() => useCancelMessage('http://api.test'));

    let first: Promise<StopTurnOutcome> | undefined;
    await act(async () => {
      first = result.current(sessionId);
      await Promise.resolve();
    });
    expect(activeChatsStore.getSnapshot()[sessionId]?.stopPending).toBe(true);
    expect(activeChatsStore.getSnapshot()[sessionId]?.status).toBe('sending');

    // The double click.
    let second: StopTurnOutcome | undefined;
    await act(async () => {
      second = await result.current(sessionId);
    });
    expect(second).toEqual({ kind: 'not-running' });
    expect(interruptOrchestrationTurnMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      settle(cooperativeStop);
      await first;
    });
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'idle',
      stopPending: false,
    });
  });

  it('does not dispatch a second interrupt after the first receipt settles but before its terminal event arrives (#921)', async () => {
    interruptOrchestrationTurnMock
      .mockResolvedValueOnce(cooperativeStop)
      .mockResolvedValueOnce({
        outcome: 'no-active-turn',
        threadId: 'server-thread-1',
      });
    activeChatsStore.updateChat(sessionId, {
      orchestrationTurnOpen: true,
      error: undefined,
    });
    const { result } = renderHook(() => useCancelMessage('http://api.test'));

    let first: StopTurnOutcome | undefined;
    let second: StopTurnOutcome | undefined;
    await act(async () => {
      first = await result.current(sessionId);
      // A real double-click can put the second click after the fast HTTP
      // receipt but before turn.aborted reaches the browser event stream.
      second = await result.current(sessionId);
    });

    expect(first).toEqual({ kind: 'settled', result: cooperativeStop });
    expect(second).toEqual({ kind: 'not-running' });
    expect(interruptOrchestrationTurnMock).toHaveBeenCalledTimes(1);
    expect(activeChatsStore.getSnapshot()[sessionId]).toMatchObject({
      status: 'idle',
      orchestrationTurnOpen: false,
      stopPending: false,
    });
    expect(activeChatsStore.getSnapshot()[sessionId]?.error).toBeUndefined();
  });

  // (live verification): the send path clears `abortController`
  // the moment the orchestration POST returns its receipt — seconds into a
  // turn that then streams for minutes. Stop must still work for the whole of
  // that turn; before this fix it silently did nothing.
  it('still interrupts the turn after the send path has released the browser stream', async () => {
    activeChatsStore.updateChat(sessionId, {
      abortController: undefined,
      status: 'sending',
      orchestrationTurnOpen: true,
    });
    const { result } = renderHook(() => useCancelMessage('http://api.test'));

    let outcome: StopTurnOutcome | undefined;
    await act(async () => {
      outcome = await result.current(sessionId);
    });

    expect(interruptOrchestrationTurnMock).toHaveBeenCalledWith({
      threadId: 'server-thread-1',
      apiBase: 'http://api.test',
    });
    expect(outcome?.kind).toBe('settled');
    expect(activeChatsStore.getSnapshot()[sessionId]?.status).toBe('idle');
  });

  // The engine session may not exist yet when Stop is pressed; the server
  // records the cancel and applies it to the turn that starts.
  it('renders the deferred stop the server recorded before the turn existed', async () => {
    interruptOrchestrationTurnMock.mockResolvedValueOnce({
      outcome: 'pending-turn-start',
      threadId: 'server-thread-1',
    });
    const { result } = renderHook(() => useCancelMessage('http://api.test'));

    let outcome: StopTurnOutcome | undefined;
    await act(async () => {
      outcome = await result.current(sessionId);
    });

    expect(describeStopTurnOutcome(outcome as StopTurnOutcome)).toContain(
      'interrupted as soon as it does',
    );
  });

  // The label must describe what the SERVER derived. A cooperative stop keeps
  // the engine warm; only the forced path ends the process. A stop that took
  // effect leads with "Stopped." (#898).
  it.each([
    [
      'cooperative',
      { outcome: 'cooperative', threadId: 'server-thread-1', turnId: 't' },
      /^Stopped\. .*engine is kept warm/,
    ],
    [
      'forced',
      { outcome: 'forced', threadId: 'server-thread-1', turnId: 't' },
      /^Stopped\. .*forced the turn to stop/,
    ],
    [
      'turn-completed',
      { outcome: 'turn-completed', threadId: 'server-thread-1', turnId: 't' },
      /finished before the stop took effect/,
    ],
    [
      'no-active-turn',
      { outcome: 'no-active-turn', threadId: 'server-thread-1' },
      /no turn running to stop/,
    ],
  ])(
    'renders the %s outcome the server derived',
    async (_name, serverResult, expected) => {
      interruptOrchestrationTurnMock.mockResolvedValueOnce(serverResult);
      const { result } = renderHook(() => useCancelMessage('http://api.test'));

      let outcome: StopTurnOutcome | undefined;
      await act(async () => {
        outcome = await result.current(sessionId);
      });

      expect(outcome).toEqual({ kind: 'settled', result: serverResult });
      const copy = describeStopTurnOutcome(outcome as StopTurnOutcome);
      expect(copy).toMatch(expected);
      // The raw engine field never reaches the reader (#898).
      expect(copy).not.toContain('stop_reason');
    },
  );
});
