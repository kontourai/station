/** @vitest-environment jsdom */
/**
 * The composer send's durability seam: its outbox row is `invoking` BEFORE
 * the request goes out, the composer's saved draft is let go only once that
 * row is durable, and the row then follows what Station's answer proves.
 * Drives the real `useSendMessage` and the real outbox Module over an
 * in-memory storage Adapter; only the network call is scripted.
 */

import { AUTHORITY_OBSERVATION_SCHEMA_VERSION } from '@kontourai/station-contracts/authority-observation';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  conversationCapabilitiesFromAuthority,
  type StationConnection,
} from '../connections/station-connection';
import { outboundStationIdentity } from '../connections/station-state';

vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    namespace: 'authority-1',
    status: 'verified',
  }),
}));

const sendExecutionMessageMock = vi.fn();
const getTurnDeliveryMock = vi.fn();
const interruptMock = vi.fn();
const getQueryDataMock = vi.fn();
const invalidateQueriesMock = vi.fn();
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  sendExecutionMessage: (...args: unknown[]) =>
    sendExecutionMessageMock(...args),
  getTurnDelivery: (...args: unknown[]) => getTurnDeliveryMock(...args),
}));

vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({
    updateChat: (id: string, updates: unknown) =>
      activeChatsStore.updateChat(id, updates as never),
    clearInput: (id: string) => activeChatsStore.clearInput(id),
    assignConversationId: (id: string, conversationId: string) =>
      activeChatsStore.assignConversationId(id, conversationId),
    addEphemeralMessage: (id: string, message: unknown) =>
      activeChatsStore.addEphemeralMessage(id, message as never),
    clearEphemeralMessages: (id: string) =>
      activeChatsStore.clearEphemeralMessages(id),
  }),
}));
vi.mock('../hooks/useStreamingMessage', () => ({
  useStreamingMessage: () => ({ clearStreamingMessage: vi.fn() }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    orchestrationQueries: actual.orchestrationQueries,
    conversationQueries: {
      inventory: () => ({ queryKey: ['conversation-inventory'] }),
    },
    useEngineConnectionsQuery: () => ({ data: [] }),
    useConfigQuery: () => ({
      data: undefined,
      error: null,
      dataUpdatedAt: 0,
      refetch: vi.fn(),
    }),
    useAgentsQuery: () => ({ data: [], error: null }),
    useInvalidateQuery: () => vi.fn(),
    useQueryClient: () => ({
      getQueryData: (...args: unknown[]) => getQueryDataMock(...args),
      invalidateQueries: (...args: unknown[]) => invalidateQueriesMock(...args),
    }),
    interruptOrchestrationTurn: (...args: unknown[]) => interruptMock(...args),
    isProvablyNotSent: actual.isProvablyNotSent,
  };
});

import {
  ChatHttpError,
  StationHttpError,
  StationRequestTimeoutError,
} from '@kontourai/station-sdk/client';
import { activeChatsStore } from '../contexts/active-chats-store';
import { finalizeAssistantTurn } from '../hooks/orchestration/assistantTurn';
import { handleTurnStartedEvent } from '../hooks/orchestration/turnHandlers';
import {
  useCancelMessage,
  useSendMessage,
} from '../hooks/useActiveChatSessionMessaging';
import { discardMessage } from '../lib/messageDeliveryActions';
import {
  _resetOutboundQueueStorage,
  _setOutboundQueueStorage,
  noteCurrentStation,
  type OutboundDispatchTurn,
  outboundDispatch,
} from '../lib/outboundQueue';
import { messageDeliveryStateFor } from '../utils/messageDeliveryState';

const chat = 'chat-delivery-1';
const hostStation = {
  apiBase: 'http://api.test',
  authorityNamespace: 'authority-1',
  host: true,
};
const peerConnection: StationConnection = {
  environmentId: 'peer',
  stationName: 'Peer',
  stationKey: 'peer',
  runtimeKey: 'peer-runtime',
  routeKind: 'relay',
  targetApiBase: 'https://source.test/api/environments/peers/peer/chat-api',
  authorityNamespace: 'source:peer-principal',
  requestScope: {
    apiBase: 'https://source.test',
    authorityKey: 'source-owner',
  },
  isCurrent: () => true,
  binding: {
    version: 1,
    environmentId: 'peer',
    stationName: 'Peer',
    affinity: {
      kind: 'peer',
      sourceEnvironmentId: 'source',
      sourceConnectionId: 'profile',
      principalNamespace: 'peer-principal',
    },
  },
  capabilities: conversationCapabilitiesFromAuthority(
    {
      schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
      environmentId: 'peer',
      principal: { kind: 'human', id: 'human:owner' },
      grant: {
        kind: 'device',
        deviceId: 'peer-device',
        grantedScopes: ['orchestration:operate'],
      },
    },
    { remote: true, mutationAllowed: true },
  ),
};

function memoryStorage(values = new Map<string, unknown>()) {
  noteCurrentStation(hostStation);
  _setOutboundQueueStorage({
    getItem: async (key) => values.get(key),
    setItem: async (key, next) => {
      values.set(key, next);
    },
    updateItem: async (key, updater) => {
      values.set(key, updater(values.get(key)));
    },
  });
}

function receipt(providerTurnId = 'provider-turn-1') {
  return {
    conversationId: chat,
    sessionId: chat,
    providerTurnId,
    target: { kind: 'agent', id: 'codex' },
    resolution: {},
  };
}

describe('useSendMessage: durable before the request', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps an implementation: a case's cache must not reach the next.
    getQueryDataMock.mockReset();
    memoryStorage();
    activeChatsStore.initChat(chat, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'New chat',
      projectSlug: 'station',
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    _resetOutboundQueueStorage();
    noteCurrentStation(undefined);
    activeChatsStore.removeChat(chat);
    activeChatsStore.removeChat('peer-stop-tab');
  });

  it('keeps text after a reload refusal and sends it under a new key only when asked', async () => {
    const error = new ChatHttpError(
      new StationHttpError(400, 'configuration changed', {
        code: 'agent_configuration_changed',
        kind: 'conflict',
        failurePhase: 'refused',
      }),
      true,
    );
    sendExecutionMessageMock.mockRejectedValueOnce(error);
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    const content = 'Keep my message';
    await act(async () => {
      await result.current(chat, 'codex', undefined, content);
    });
    const state = activeChatsStore.getSnapshot()[chat]!;
    expect(state.input).toBe(content);
    expect(
      state.messages?.find((entry) => entry.role === 'user'),
    ).toMatchObject({
      content,
      deliveryNotice: {
        state: 'not-sent',
        code: 'agent_configuration_changed',
        canRetry: false,
        description:
          "Your agents changed just now, so this wasn't sent. Send it again.",
      },
    });
    expect(await outboundDispatch.snapshot()).toEqual([]);
    expect(sendExecutionMessageMock).toHaveBeenCalledOnce();
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    await act(async () => {
      await result.current(chat, 'codex', undefined, content);
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
    const keys = sendExecutionMessageMock.mock.calls.map(
      ([, body]) => body.clientTurnId,
    );
    expect(keys).toEqual([expect.any(String), expect.any(String)]);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it.each(['refused', 'failed', 'indeterminate', undefined] as const)(
    'a provider ambiguity diagnostic with phase %s reflects only verified refusal evidence',
    async (failurePhase) => {
      const error = new ChatHttpError(
        new StationHttpError(400, 'Unrelated recorded diagnostic', {
          code: 'model_provider_ambiguous',
          kind: 'model_unavailable',
          failurePhase,
        }),
        true,
      );
      sendExecutionMessageMock.mockRejectedValueOnce(error);
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      const onAdmission = vi.fn();
      const onStationRefusal = vi.fn();
      await act(async () => {
        const sent = result.current(
          chat,
          'codex',
          undefined,
          'A message with a coded outcome',
          undefined,
          undefined,
          undefined,
          { onAdmission, onStationRefusal },
        );
        if (failurePhase === 'refused') await sent;
        else
          await expect(sent).rejects.toMatchObject({
            code: 'model_provider_ambiguous',
          });
      });
      const state = activeChatsStore.getSnapshot()[chat]!;
      const message = state.messages?.find((entry) => entry.role === 'user');
      if (!message) throw new Error('Expected the submitted message');
      if (failurePhase === 'refused') {
        expect(onStationRefusal).toHaveBeenCalledWith(error);
        expect(onAdmission).toHaveBeenCalledWith('not-invoked', error);
        expect(message.deliveryNotice).toMatchObject({
          state: 'not-sent',
          code: 'model_provider_ambiguous',
          description:
            'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
        });
        expect(message.action).toBeUndefined();
        expect(await outboundDispatch.snapshot()).toEqual([]);
      } else {
        expect(message.deliveryNotice).toBeUndefined();
        expect(messageDeliveryStateFor(state, message)).toBe('unconfirmed');
        expect(await outboundDispatch.snapshot()).toEqual([
          expect.objectContaining({ status: 'may-have-started' }),
        ]);
      }
    },
  );

  it.each([
    [
      'chat-part-somebody-elses',
      'Somebody else started all or part of this chat, so you can’t write in it. Start a new one instead.',
    ],
    ['another-code', 'Try again in a moment.'],
  ])(
    'a send refused with %s says at the message what is true',
    async (code, words) => {
      const elses = code === 'chat-part-somebody-elses';
      sendExecutionMessageMock.mockRejectedValueOnce(
        new ChatHttpError(
          new StationHttpError(400, elses ? words : 'Something', { code }),
          true,
        ),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result
          .current(chat, 'codex', undefined, 'Keep these words')
          ?.catch(() => undefined);
      });
      const state = activeChatsStore.getSnapshot()[chat]!;
      const message = state.messages?.find((entry) => entry.role === 'user');
      expect(message?.content).toBe('Keep these words');
      expect(message?.deliveryNotice).toMatchObject({
        state: 'not-sent',
        description: words,
      });
      // The same request is refused again, so nothing offers it again; a
      // refusal that may pass keeps its Retry.
      expect(message?.action?.label).toBe(elses ? undefined : 'Retry');
      expect(message?.deliveryNotice?.diagnostic).toBe(
        elses ? '' : 'another-code: Something',
      );
      expect(state.status).toBe(elses ? 'idle' : 'error');
    },
  );

  it.each(['host', 'peer'] as const)(
    'keeps a %s turn settled when completion precedes the admission response',
    async (route) => {
      const connection = route === 'peer' ? peerConnection : undefined;
      if (connection)
        activeChatsStore.updateChat(chat, {
          stationBinding: connection.binding,
        });
      sendExecutionMessageMock.mockImplementationOnce(async (_base, body) => {
        handleTurnStartedEvent(
          {
            provider: 'codex',
            threadId: chat,
            turnId: 'provider-turn-1',
            eventId: 'started-before-receipt',
            createdAt: '2026-11-05T00:00:00.000Z',
            method: 'turn.started',
            clientTurnId: body.clientTurnId,
            prompt: 'Finish before admission returns.',
          },
          activeChatsStore,
          connection,
        );
        finalizeAssistantTurn(
          chat,
          'Completed before admission returned.',
          { turnId: 'provider-turn-1' },
          connection,
        );
        return receipt();
      });
      const { result } = renderHook(() => useSendMessage('http://host.test'));
      await act(async () => {
        await result.current(
          chat,
          'codex',
          undefined,
          'Finish before admission returns.',
          undefined,
          undefined,
          'fast-turn',
          { connection },
        );
      });
      expect(activeChatsStore.getSnapshot()[chat]).toMatchObject({
        status: 'idle',
        orchestrationStatus: 'idle',
        orchestrationTurnOpen: false,
        streamingMessage: undefined,
        currentSessionId: chat,
      });
      expect(activeChatsStore.getSnapshot()[chat]?.messages).toContainEqual(
        expect.objectContaining({
          content: 'Completed before admission returned.',
        }),
      );
    },
  );

  it('refreshes the open patch review for the accepted execution Session after a handoff', async () => {
    const executionSessionId = 'post-handoff-session';
    activeChatsStore.updateChat(chat, {
      stationBinding: peerConnection.binding,
      currentSessionId: executionSessionId,
      executionOnCurrentStation: true,
    });
    const queryClient = new QueryClient();
    invalidateQueriesMock.mockImplementationOnce((filters) =>
      queryClient.invalidateQueries(filters),
    );
    const queryKey = [
      'turn-checkpoint-diff',
      peerConnection.targetApiBase,
      peerConnection.requestScope.authorityKey,
      executionSessionId,
      'reviewed-turn',
      true,
    ];
    const clientTurnId = 'turn-with-patch-comment';
    let sentWith: string | undefined;
    const readReview = vi.fn(async () => ({ sentWith }));
    const review = renderHook(() =>
      useQuery(
        { queryKey, queryFn: readReview, staleTime: Infinity },
        queryClient,
      ),
    );
    await waitFor(() => expect(review.result.current.isSuccess).toBe(true));
    expect(review.result.current.data?.sentWith).toBeUndefined();
    sendExecutionMessageMock.mockImplementationOnce(async () => {
      sentWith = clientTurnId;
      return { ...receipt(), sessionId: executionSessionId };
    });
    const { result } = renderHook(() => useSendMessage('http://host.test'));
    await act(async () => {
      expect(
        await result.current(
          chat,
          'codex',
          chat,
          'Review.\n\nPatch comment fixture',
          undefined,
          undefined,
          clientTurnId,
          { connection: peerConnection },
        ),
      ).toBe(true);
    });
    await waitFor(() =>
      expect(review.result.current.data?.sentWith).toBe(clientTurnId),
    );
  });

  it('issues a peer send through its pinned principal and target catalog, with peer-owned durable evidence', async () => {
    activeChatsStore.updateChat(chat, {
      stationBinding: peerConnection.binding,
      executionOnCurrentStation: true,
    });
    let durable: unknown;
    sendExecutionMessageMock.mockImplementationOnce(async () => {
      durable = (await outboundDispatch.snapshot())[0];
      return receipt();
    });
    const { result } = renderHook(() => useSendMessage('http://host.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        undefined,
        'for the peer',
        undefined,
        undefined,
        'peer-send-key',
        { connection: peerConnection },
      );
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledOnce();
    expect(sendExecutionMessageMock.mock.calls[0]?.[0]).toBe(
      peerConnection.targetApiBase,
    );
    expect(sendExecutionMessageMock.mock.calls[0]?.[1]).toMatchObject({
      clientTurnId: 'peer-send-key',
      target: { environment: { kind: 'current' } },
    });
    expect(sendExecutionMessageMock.mock.calls[0]?.[2]).toMatchObject({
      requestScope: peerConnection.requestScope,
    });
    expect(durable).toMatchObject({
      station: outboundStationIdentity(peerConnection),
      clientTurnId: 'peer-send-key',
      status: 'invoking',
    });
    expect(getQueryDataMock).toHaveBeenCalledWith([
      'agents',
      peerConnection.targetApiBase,
      peerConnection.requestScope.authorityKey,
    ]);
    expect(getQueryDataMock).not.toHaveBeenCalledWith(['agents']);
  });

  it('a paired refusal keeps its user bubble and shared Not sent evidence', async () => {
    activeChatsStore.updateChat(chat, {
      stationBinding: peerConnection.binding,
      input: 'keep this draft',
      executionOnCurrentStation: true,
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      Object.assign(new Error('insufficient_scope'), {
        status: 424,
        code: 'peer_chat_target_refused',
        stationEnvelope: true,
        details: {
          version: 1,
          failureAuthority: 'target',
          environmentId: 'peer',
          remoteStatus: 403,
          disposition: 'refused-before-dispatch',
          mutationKey: 'refused-key',
        },
      }),
    );
    const { result } = renderHook(() => useSendMessage('http://host.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        undefined,
        'keep this draft',
        undefined,
        undefined,
        'refused-key',
        { connection: peerConnection },
      );
    });
    const state = activeChatsStore.getSnapshot()[chat];
    // A definite refusal preserves both the not-sent bubble and editable text.
    expect(state?.input).toBe('keep this draft');
    expect(state?.sendAwaitingTurnStart).not.toBe(true);
    expect(state?.messages?.at(-1)?.deliveryNotice).toMatchObject({
      state: 'not-sent',
      description: "Peer didn't accept this message.",
      diagnostic: 'peer_chat_target_refused: insufficient_scope',
    });
    expect(state?.messages?.at(-1)?.content).not.toContain(
      'insufficient_scope',
    );
  });

  it('a paired lost response holds its original key without automatic replay', async () => {
    activeChatsStore.updateChat(chat, {
      stationBinding: peerConnection.binding,
      executionOnCurrentStation: true,
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );
    const { result } = renderHook(() => useSendMessage('http://host.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        undefined,
        'once only',
        undefined,
        undefined,
        'uncertain-peer-key',
        { connection: peerConnection },
      );
    });
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.status).toBe('idle');
    expect(state?.deliveryChecks?.['uncertain-peer-key']).toBe('indeterminate');
    expect(state?.ephemeralMessages ?? []).toEqual([]);
    expect(await outboundDispatch.snapshot()).toEqual([
      expect.objectContaining({
        clientTurnId: 'uncertain-peer-key',
        status: 'may-have-started',
      }),
    ]);
    expect(sendExecutionMessageMock).toHaveBeenCalledOnce();
  });

  it('binds Stop to B and leaves an A turn with colliding execution ids running', async () => {
    activeChatsStore.updateChat(chat, {
      status: 'sending',
      orchestrationSessionStarted: true,
      conversationId: 'same-conversation',
      currentSessionId: 'same-execution',
      conversationActivity: {
        conversationId: 'same-conversation',
        asOfSequence: 1,
        openTurn: {
          threadId: 'same-execution',
          turnId: 'same-turn',
          startedAt: '2026-11-04T00:00:00.000Z',
        },
      },
      openTurnId: 'same-turn',
      orchestrationTurnOpen: true,
    });
    activeChatsStore.initChat('peer-stop-tab', {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Peer',
      stationBinding: peerConnection.binding,
    });
    activeChatsStore.updateChat('peer-stop-tab', {
      status: 'sending',
      orchestrationSessionStarted: true,
      conversationId: 'same-conversation',
      currentSessionId: 'same-execution',
      conversationActivity: {
        conversationId: 'same-conversation',
        asOfSequence: 1,
        openTurn: {
          threadId: 'same-execution',
          turnId: 'same-turn',
          startedAt: '2026-11-04T00:00:00.000Z',
        },
      },
      openTurnId: 'same-turn',
      orchestrationTurnOpen: true,
    });
    interruptMock.mockResolvedValueOnce({
      outcome: 'cooperative',
      threadId: 'same-execution',
      turnId: 'same-turn',
    });
    const { result } = renderHook(() =>
      useCancelMessage('http://host.test', peerConnection),
    );
    await act(async () => {
      await result.current('peer-stop-tab');
    });
    expect(interruptMock).toHaveBeenCalledOnce();
    expect(interruptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        apiBase: peerConnection.targetApiBase,
        requestScope: peerConnection.requestScope,
        threadId: 'same-execution',
        turnId: 'same-turn',
      }),
    );
    expect(activeChatsStore.getSnapshot()[chat]).toMatchObject({
      status: 'sending',
      orchestrationTurnOpen: true,
    });
    expect(activeChatsStore.getSnapshot()['peer-stop-tab']).toMatchObject({
      status: 'idle',
      orchestrationTurnOpen: false,
    });
  });

  it('records the send invoking, then lets the draft go, then makes the request; the bubble and the request share one key', async () => {
    const order: string[] = [];
    let rowAtRequest: unknown;
    sendExecutionMessageMock.mockImplementation(async (_apiBase, body) => {
      order.push('request');
      rowAtRequest = (await outboundDispatch.snapshot()).find(
        (row) => row.clientTurnId === body.clientTurnId,
      );
      return receipt();
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        undefined,
        'keep me',
        undefined,
        undefined,
        undefined,
        {
          onDurable: () => order.push('durable'),
        },
      );
    });
    expect(order).toEqual(['durable', 'request']);
    const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
      clientTurnId: string;
      conversationId: string;
    };
    expect(rowAtRequest).toMatchObject({
      clientTurnId: body.clientTurnId,
      status: 'invoking',
      origin: 'live',
      content: 'keep me',
      conversationId: body.conversationId,
      projectSlug: 'station',
    });
    const bubble = activeChatsStore
      .getSnapshot()
      [chat]?.messages?.find((message) => message.role === 'user');
    expect(bubble?.clientId).toBe(body.clientTurnId);
    // Station answered with the turn: the row is gone and the bubble reads
    // delivered.
    expect(await outboundDispatch.snapshot()).toEqual([]);
    expect(
      messageDeliveryStateFor(activeChatsStore.getSnapshot()[chat], bubble!),
    ).toBe('delivered');
  });

  it("no answer: one message says so, and its Discard withdraws the row awaiting Station's lookup", async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(chat, 'codex', undefined, 'no answer came back');
    });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
      clientTurnId: string;
    };
    // The bubble's own note speaks for it; nothing else in the chat does.
    expect(
      activeChatsStore.getSnapshot()[chat]?.ephemeralMessages ?? [],
    ).toEqual([]);
    await act(async () => {
      await discardMessage(chat, body.clientTurnId, 'unconfirmed');
    });
    expect(activeChatsStore.getSnapshot()[chat]?.error).toBeUndefined();
    expect(await outboundDispatch.snapshot()).toEqual([]);
    expect(
      activeChatsStore
        .getSnapshot()
        [chat]?.messages?.some(
          (message) => message.clientId === body.clientTurnId,
        ),
    ).toBe(false);
  });

  it.each([
    [
      'pending',
      'the automatic lookup',
      (_key: string) =>
        outboundDispatch.reconcile(
          async (turn) => ({
            outcome: 'not-received' as const,
            conversationId: turn.conversationId!,
            clientTurnId: turn.clientTurnId,
          }),
          { station: hostStation },
        ),
    ],
    [
      'failed',
      'Check',
      (key: string) =>
        outboundDispatch.check(
          key,
          async (turn) => ({
            outcome: 'not-received' as const,
            conversationId: turn.conversationId!,
            clientTurnId: turn.clientTurnId,
          }),
          hostStation,
        ),
    ],
  ] as const)(
    'Discard still withdraws a %s row, after %s answered that Station never received it',
    async (status, _asker, stationAnswersNotReceived) => {
      sendExecutionMessageMock.mockRejectedValueOnce(
        new TypeError('Failed to fetch'),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(chat, 'codex', undefined, 'never arrived');
      });
      const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
        clientTurnId: string;
      };
      // No longer awaiting the lookup: an ordinary unsent message that has
      // not gone yet.
      await stationAnswersNotReceived(body.clientTurnId);
      expect(await outboundDispatch.snapshot()).toEqual([
        expect.objectContaining({ clientTurnId: body.clientTurnId, status }),
      ]);
      await act(async () => {
        await discardMessage(chat, body.clientTurnId, 'not-sent');
      });
      expect(activeChatsStore.getSnapshot()[chat]?.error).toBeUndefined();
      expect(await outboundDispatch.snapshot()).toEqual([]);
      expect(
        activeChatsStore
          .getSnapshot()
          [chat]?.messages?.some(
            (message) => message.clientId === body.clientTurnId,
          ),
      ).toBe(false);
      // Withdrawn for good, as any discard: no window sends this key again.
      expect((await outboundDispatch.retiredKeys()).discarded).toContain(
        body.clientTurnId,
      );
    },
  );

  it('a send that fails on this device before its request is made leaves no outbox row: the composer has the text and nothing resends it', async () => {
    // A follow-up to a busy chat that still carries an approval pick Station
    // has not received: refused here, before any request.
    activeChatsStore.updateChat(chat, {
      status: 'sending',
      conversationId: chat,
      queuedApprovalMode: 'ask',
    });
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useSendMessage('http://api.test', undefined, onError),
    );
    const onDurable = vi.fn();
    await act(async () => {
      await result.current(
        chat,
        'codex',
        chat,
        'follow up',
        undefined,
        undefined,
        undefined,
        { onDurable },
      );
    });
    // The row was written before the attempt, as for every text send.
    expect(onDurable).toHaveBeenCalledOnce();
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Apply the pending approval choice before queuing a follow-up.',
      }),
    );
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('follow up');
    expect(state?.messages?.some((message) => message.role === 'user')).toBe(
      false,
    );
    // Nothing reached Station, and the composer holds the only copy: no row
    // is left for the lookup to release and the flush to send a second time.
    expect(await outboundDispatch.snapshot()).toEqual([]);
  });

  it('a send whose answer could not be read stays with its outbox row: the composer is not handed a second copy', async () => {
    // Not a transport failure and not Station's refusal: the request was
    // made, so only Station's lookup can say what became of it.
    sendExecutionMessageMock.mockRejectedValueOnce(
      new SyntaxError('Unexpected token < in JSON at position 0'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(chat, 'codex', undefined, 'answer unreadable');
    });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
      clientTurnId: string;
    };
    expect(await outboundDispatch.snapshot()).toEqual([
      expect.objectContaining({
        clientTurnId: body.clientTurnId,
        content: 'answer unreadable',
        status: 'invoking',
        awaitingLookup: true,
      }),
    ]);
    const state = activeChatsStore.getSnapshot()[chat];
    // One copy: the bubble and its row. The composer stays empty and the
    // chat offers no Retry beside the automatic resend.
    expect(state?.input).toBe('');
    expect(state?.status).toBe('queued');
    expect(
      state?.messages?.filter(
        (message) => message.clientId === body.clientTurnId,
      ),
    ).toHaveLength(1);
    expect(state?.ephemeralMessages ?? []).toEqual([]);
  });

  it("no answer at all: the row is released for Station's lookup under the SAME key, never resent blind", async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(chat, 'codex', undefined, 'lost in transit');
    });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
      clientTurnId: string;
    };
    const [row] = await outboundDispatch.snapshot();
    expect(row).toMatchObject({
      clientTurnId: body.clientTurnId,
      status: 'invoking',
      content: 'lost in transit',
    });
    expect(row?.liveInFlight).toBeUndefined();
    // Station says it never got it: only now is it pending, same key.
    await outboundDispatch.reconcile(
      async (turn) => ({
        outcome: 'not-received',
        conversationId: turn.conversationId!,
        clientTurnId: turn.clientTurnId,
      }),
      { station: hostStation },
    );
    expect(await outboundDispatch.snapshot()).toEqual([
      expect.objectContaining({
        clientTurnId: body.clientTurnId,
        status: 'pending',
      }),
    ]);
  });

  describe('a first send that was shown an engine and an account', () => {
    const shown = { profileRef: null, namespace: 'n'.repeat(32) };
    const catalog = (connectionId: string) => ({
      agents: [
        { slug: 'codex', execution: { agentConnectionId: connectionId } },
      ],
    });
    /** What the cache holds per key: the Agent catalog, an empty ACP list, else a miss. */
    const showCatalog = (connectionId: string) =>
      getQueryDataMock.mockImplementation((key: readonly unknown[]) => {
        if (key[0] === 'agents') return catalog(connectionId);
        if (key[0] === 'acp-connections') return [];
        return undefined;
      });

    /** The queue's replay transport, as `useOutboundQueueFlush` composes it. */
    async function replay(
      send: ReturnType<typeof useSendMessage>,
    ): Promise<unknown[]> {
      const outcomes: unknown[] = [];
      await outboundDispatch.flush(async (turn, claim) => {
        let outcome: unknown;
        try {
          outcome = await send(
            turn.sessionId,
            turn.agentSlug,
            turn.conversationId,
            turn.content,
            turn.attachments,
            turn.ambientContext,
            turn.clientTurnId,
            {
              skipInMemoryQueueOnBusy: true,
              dispatch: claim,
              executionSnapshot: {
                projectSlug: turn.projectSlug,
                executionAgentId: turn.executionAgentId,
                executionOnCurrentStation: turn.executionOnCurrentStation,
                expectedDefinitionFingerprint:
                  turn.expectedDefinitionFingerprint,
                expectedEngine: turn.expectedEngine,
                expectedCredential: turn.expectedCredential,
                initialChatMemoryMode: turn.initialChatMemoryMode,
                requestedModel: turn.requestedModel,
                requestedProviderOptions: turn.requestedProviderOptions,
                model: turn.model,
                providerOptions: turn.providerOptions,
              },
            },
          );
        } catch (error) {
          // A definitive refusal reaches the queue as a thrown one.
          outcomes.push({
            kind: 'threw',
            code: (error as { code?: unknown }).code,
          });
          throw error;
        }
        const result =
          outcome && typeof outcome === 'object' && 'kind' in outcome
            ? outcome
            : { kind: 'not-invoked' as const };
        outcomes.push(result);
        return result as never;
      });
      return outcomes;
    }

    it('keeps a restricted first send until explicit Retry, repeats its key and releases the setting on receipt', async () => {
      activeChatsStore.updateChat(chat, { initialChatMemoryMode: 'temporary' });
      sendExecutionMessageMock.mockRejectedValueOnce(
        new TypeError('Failed to fetch'),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          chat,
          'codex',
          undefined,
          'Keep the first turn private',
        );
      });
      const sent = sendExecutionMessageMock.mock.calls[0]?.[1];
      expect(sent).toMatchObject({
        initialChatMemoryMode: 'temporary',
        automaticBackground: false,
      });
      expect(await outboundDispatch.snapshot()).toEqual([
        expect.objectContaining({
          initialChatMemoryMode: 'temporary',
          status: 'invoking',
        }),
      ]);
      await outboundDispatch.reconcile(
        async (turn) => ({
          outcome: 'not-received',
          conversationId: turn.conversationId!,
          clientTurnId: turn.clientTurnId,
        }),
        { station: hostStation },
      );
      expect(await replay(result.current)).toEqual([]);
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
      expect(await outboundDispatch.snapshot()).toEqual([
        expect.objectContaining({ status: 'failed' }),
      ]);
      await outboundDispatch.retry(sent.clientTurnId, hostStation, chat);
      activeChatsStore.updateChat(chat, { initialChatMemoryMode: undefined });
      sendExecutionMessageMock.mockResolvedValueOnce(receipt());
      await act(async () => {
        await replay(result.current);
      });
      expect(sendExecutionMessageMock.mock.calls[1]?.[1]).toMatchObject({
        initialChatMemoryMode: 'temporary',
        clientTurnId: sent.clientTurnId,
        automaticBackground: false,
      });
      expect(
        activeChatsStore.getSnapshot()[chat]?.initialChatMemoryMode,
      ).toBeUndefined();
    });
    it('requires the restricted first turn to come from the person on this Station', async () => {
      activeChatsStore.updateChat(chat, { initialChatMemoryMode: 'read-only' });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(chat, 'codex', undefined, '/mcp:prompt');
        await result.current(chat, 'codex', 'existing', 'another turn');
        await result.current(
          chat,
          'codex',
          chat,
          'replay',
          undefined,
          undefined,
          'turn-key',
          {
            dispatch: { indeterminate: async () => 'applied' as const },
            executionSnapshot: { initialChatMemoryMode: 'read-only' },
          },
        );
      });
      expect(sendExecutionMessageMock).not.toHaveBeenCalled();
      expect(activeChatsStore.getSnapshot()[chat]?.initialChatMemoryMode).toBe(
        'read-only',
      );
      sendExecutionMessageMock.mockResolvedValueOnce(receipt());
      await act(async () => {
        await result.current(chat, 'codex', undefined, 'Go');
      });
      expect(sendExecutionMessageMock.mock.calls[0]?.[1]).toMatchObject({
        initialChatMemoryMode: 'read-only',
      });
      expect(
        activeChatsStore.getSnapshot()[chat]?.initialChatMemoryMode,
      ).toBeUndefined();
    });
    it('keeps what it was shown in its durable row', async () => {
      showCatalog('codex');
      activeChatsStore.updateChat(chat, {
        projectSlug: undefined,
        expectedCredential: shown,
      });
      sendExecutionMessageMock.mockRejectedValueOnce(
        new TypeError('Failed to fetch'),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(chat, 'codex', undefined, 'held until signed in');
      });

      expect(sendExecutionMessageMock.mock.calls[0]?.[1]).toMatchObject({
        target: {
          expectedCredential: shown,
          expectedEngine: { kind: 'connection', connectionId: 'codex' },
        },
      });
      expect(await outboundDispatch.snapshot()).toEqual([
        expect.objectContaining({
          status: 'invoking',
          expectedCredential: shown,
          expectedEngine: { kind: 'connection', connectionId: 'codex' },
        }),
      ]);
    });

    it('is replayed after Station never received it with the same engine and account, even once the chat and the catalog have moved on', async () => {
      showCatalog('codex');
      activeChatsStore.updateChat(chat, {
        projectSlug: undefined,
        expectedCredential: shown,
      });
      sendExecutionMessageMock.mockRejectedValueOnce(
        new TypeError('Failed to fetch'),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(chat, 'codex', undefined, 'held until signed in');
      });
      await outboundDispatch.reconcile(
        async (turn) => ({
          outcome: 'not-received',
          conversationId: turn.conversationId!,
          clientTurnId: turn.clientTurnId,
        }),
        { station: hostStation },
      );
      // Meanwhile the chat forgot its expectation and the Agent's catalog now
      // shows another engine: neither may rewrite what the first send was shown.
      activeChatsStore.updateChat(chat, { expectedCredential: undefined });
      showCatalog('claude');
      sendExecutionMessageMock.mockResolvedValueOnce(receipt());

      await act(async () => {
        await replay(result.current);
      });

      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
      const firstRequest = sendExecutionMessageMock.mock.calls[0]?.[1] as {
        clientTurnId: string;
      };
      expect(sendExecutionMessageMock.mock.calls[1]?.[1]).toMatchObject({
        clientTurnId: firstRequest.clientTurnId,
        target: {
          expectedCredential: shown,
          expectedEngine: { kind: 'connection', connectionId: 'codex' },
        },
      });
    });

    it('is refused on replay after the account changed: the draft is kept, the row stays, and nothing starts', async () => {
      showCatalog('codex');
      activeChatsStore.updateChat(chat, {
        projectSlug: undefined,
        expectedCredential: shown,
      });
      sendExecutionMessageMock.mockRejectedValueOnce(
        new TypeError('Failed to fetch'),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(chat, 'codex', undefined, 'held until signed in');
      });
      await outboundDispatch.reconcile(
        async (turn) => ({
          outcome: 'not-received',
          conversationId: turn.conversationId!,
          clientTurnId: turn.clientTurnId,
        }),
        { station: hostStation },
      );
      // The account changed since: Station answers the replay as it would any
      // first send that was shown another account.
      sendExecutionMessageMock.mockRejectedValueOnce(
        new ChatHttpError(
          409,
          'Not the account you signed in.',
          'execution_credential_changed',
        ),
      );

      let outcomes: unknown[] = [];
      await act(async () => {
        outcomes = await replay(result.current);
      });

      // The replay stated the account it was shown, so the server could refuse.
      expect(sendExecutionMessageMock.mock.calls[1]?.[1]).toMatchObject({
        target: { expectedCredential: shown },
      });
      expect(outcomes).toEqual([
        { kind: 'threw', code: 'execution_credential_changed' },
      ]);
      // Nothing was started, and the message is still the person's: the row
      // holds it, and no turn or session exists for it.
      expect(await outboundDispatch.snapshot()).toEqual([
        expect.objectContaining({
          content: 'held until signed in',
          expectedCredential: shown,
        }),
      ]);
      expect(activeChatsStore.getSnapshot()[chat]?.currentSessionId).toBe(
        undefined,
      );
    });

    it('is never merged under another row, which would drop what it was shown', async () => {
      const a = await outboundDispatch.enqueue({
        clientTurnId: 'earlier',
        sessionId: chat,
        agentSlug: 'codex',
        content: 'earlier text',
      });
      await outboundDispatch.enqueue({
        clientTurnId: 'bound',
        sessionId: chat,
        agentSlug: 'codex',
        content: 'bound text',
        expectedCredential: shown,
      });
      await expect(outboundDispatch.merge('earlier', 'bound')).rejects.toThrow(
        /cannot be merged/,
      );
      void a;
    });
  });

  it.each([
    ['attachment', 'network_changed'],
    ['storage-failure', 'network_changed'],
    ['attachment', 'fetch'],
    ['attachment', 'proxy'],
    ['attachment', 'transport_reset'],
    ['attachment', 'transport_timeout'],
    ['attachment', 'transport_tls'],
    ['attachment', 'sdk-timeout'],
    ['attachment', 'abort'],
  ])(
    'looks up a received %s send after %s without a live row before any flush',
    async (mode, failure) => {
      const attachments =
        mode === 'attachment'
          ? [
              {
                id: 'image-1',
                name: 'screen.png',
                type: 'image/png',
                size: 3,
                data: 'data:image/png;base64,YWJj',
              },
            ]
          : undefined;
      if (attachments)
        activeChatsStore.updateChat(chat, {
          attachmentStages: attachments.map((attachment) => ({
            clientAttachmentId: attachment.id,
            name: attachment.name,
            mimeType: attachment.type,
            size: attachment.size,
            state: 'complete',
            progress: 1,
            delivery: 'legacy-inline',
          })),
        });
      if (mode === 'storage-failure') {
        const values = new Map<string, unknown>();
        let writes = 0;
        _setOutboundQueueStorage({
          getItem: async (key) => values.get(key),
          setItem: async (key, value) => {
            values.set(key, value);
          },
          updateItem: async (key, updater) => {
            if (++writes === 1)
              throw new Error('storage unavailable before send');
            values.set(key, updater(values.get(key)));
          },
        });
      }
      // This fixture records the server effect before losing its response.
      const turns: string[] = [];
      sendExecutionMessageMock.mockImplementation(async (_apiBase, body) => {
        expect(await outboundDispatch.snapshot()).toEqual([]);
        turns.push(body.clientTurnId);
        if (failure === 'proxy')
          throw new ChatHttpError(
            { status: 502, message: 'Bad gateway' } as never,
            false,
          );
        if (failure === 'fetch') throw new TypeError('Failed to fetch');
        if (failure === 'sdk-timeout')
          throw new StationRequestTimeoutError('http://api.test', 60000, {
            method: 'POST',
          });
        if (failure === 'abort')
          throw new DOMException('Aborted after send', 'AbortError');
        throw Object.assign(
          failure === 'network_changed'
            ? new TypeError('Network changed')
            : new Error('Lost response'),
          { code: failure },
        );
      });
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(
          chat,
          'codex',
          undefined,
          'received once',
          attachments,
        );
      });
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
      const key = turns[0]!;
      expect(await outboundDispatch.snapshot()).toEqual([
        expect.objectContaining({
          clientTurnId: key,
          conversationId: chat,
          status: 'invoking',
          awaitingLookup: true,
          station: hostStation,
        }),
      ]);
      await expect(outboundDispatch.edit(key, 'changed')).rejects.toThrow();
      await expect(outboundDispatch.discard(key)).rejects.toThrow();
      const replay = vi.fn(async (turn: Readonly<OutboundDispatchTurn>) => {
        turns.push(turn.clientTurnId);
        return { kind: 'accepted' as const, providerTurnId: 'duplicate-turn' };
      });
      await outboundDispatch.flush(replay, {
        station: hostStation,
      });
      expect(replay).not.toHaveBeenCalled();
      const lookup = vi.fn(async (turn: Readonly<OutboundDispatchTurn>) => ({
        clientTurnId: turn.clientTurnId,
        conversationId: turn.conversationId!,
        outcome: 'started' as const,
        sessionId: chat,
        turnId: 'provider-turn-original',
      }));
      await outboundDispatch.reconcile(lookup, {
        station: hostStation,
      });
      expect(lookup).toHaveBeenCalledWith(
        expect.objectContaining({ clientTurnId: key }),
      );
      await outboundDispatch.flush(replay, {
        station: hostStation,
      });
      expect(replay).not.toHaveBeenCalled();
      expect(turns).toEqual([key]);
      expect(await outboundDispatch.snapshot()).toEqual([]);
    },
  );

  it('a proxy 502 is not Station refusing: the row is kept for the lookup and the composer is not handed a second copy', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ChatHttpError(
        { status: 502, message: '<html>Bad gateway</html>' } as never,
        false,
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(chat, 'codex', undefined, 'through a proxy');
    });
    expect(await outboundDispatch.snapshot()).toEqual([
      expect.objectContaining({
        content: 'through a proxy',
        status: 'invoking',
      }),
    ]);
    expect(activeChatsStore.getSnapshot()[chat]?.input).toBe('');
  });

  it("Station's may-have-started answer keeps the text as unconfirmed, never deletes it", async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      Object.assign(
        new ChatHttpError(
          { status: 409, message: 'may have started' } as never,
          true,
        ),
        { code: 'foreground_message_indeterminate', outcome: 'indeterminate' },
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      // A may-have-started answer is rethrown to the caller by design.
      await result
        .current(chat, 'codex', undefined, 'maybe started')
        .catch(() => undefined);
    });
    const [row] = await outboundDispatch.snapshot();
    expect(row).toMatchObject({
      content: 'maybe started',
      status: 'may-have-started',
    });
    const bubble = activeChatsStore
      .getSnapshot()
      [chat]?.messages?.find((message) => message.role === 'user');
    expect(
      messageDeliveryStateFor(activeChatsStore.getSnapshot()[chat], bubble!),
    ).toBe('unconfirmed');
  });

  it.each([
    ['client_turn_in_flight', true],
    ['client_turn_input_conflict', false],
  ] as const)(
    'a Station 409 for %s preserves only an existing delivery claim',
    async (code, unconfirmed) => {
      const clientTurnId = 'held-by-station';
      sendExecutionMessageMock.mockRejectedValueOnce(
        new ChatHttpError(
          new StationHttpError(409, 'Station refused the current attempt', {
            code,
          }),
          true,
        ),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));

      await act(async () => {
        const send = result.current(
          chat,
          'codex',
          undefined,
          'A message with an existing key',
          undefined,
          undefined,
          clientTurnId,
        );
        if (unconfirmed) await expect(send).rejects.toMatchObject({ code });
        else await send;
      });

      const state = activeChatsStore.getSnapshot()[chat]!;
      const message = state.messages?.find((entry) => entry.role === 'user');
      if (unconfirmed) {
        expect(message).toBeDefined();
        expect(messageDeliveryStateFor(state, message!)).toBe('unconfirmed');
        expect(await outboundDispatch.snapshot()).toEqual([
          expect.objectContaining({ clientTurnId, status: 'may-have-started' }),
        ]);
      } else {
        expect(await outboundDispatch.snapshot()).toEqual([]);
        expect(state.deliveryChecks?.[clientTurnId]).not.toBe('indeterminate');
      }
    },
  );

  const indeterminateFor = (threadId: string) =>
    Object.assign(
      new ChatHttpError(
        { status: 409, message: 'may have started' } as never,
        true,
      ),
      {
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
        detail: { session: { threadId } },
      },
    );

  it("a continuation's may-have-started successor Session never replaces the chat's Conversation", async () => {
    activeChatsStore.assignConversationId(chat, 'codex:conv-1');
    sendExecutionMessageMock.mockRejectedValueOnce(
      indeterminateFor('codex:conv-1:session:successor'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result
        .current(chat, 'codex', undefined, 'continue please')
        .catch(() => undefined);
    });
    expect(activeChatsStore.getSnapshot()[chat]?.conversationId).toBe(
      'codex:conv-1',
    );
  });

  it('a first send that may have started adopts the observed session as its Conversation', async () => {
    expect(activeChatsStore.getSnapshot()[chat]?.conversationId).toBeFalsy();
    sendExecutionMessageMock.mockRejectedValueOnce(
      indeterminateFor('codex:first-session'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result
        .current(chat, 'codex', undefined, 'hello')
        .catch(() => undefined);
    });
    expect(activeChatsStore.getSnapshot()[chat]?.conversationId).toBe(
      'codex:first-session',
    );
  });

  it.each([
    ['the engine is busy', 'provider_turn_in_progress'],
    ['its session is still starting', 'provider_session_starting'],
  ])(
    'refused because %s: retains the not-sent bubble without a local automatic queue',
    async (_why, code) => {
      // Hold the drain's own settle timer so the held state can be read.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      sendExecutionMessageMock.mockRejectedValueOnce(
        new ChatHttpError(409, 'Not yet', code),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        await result.current(chat, 'codex', undefined, 'wait your turn');
      });
      const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
        clientTurnId: string;
      };
      const held = activeChatsStore.getSnapshot()[chat];
      expect(body.clientTurnId).toEqual(expect.any(String));
      expect(held.queuedMessages).toEqual([]);
      expect(held.pendingQueueDispatch).toBeUndefined();
      expect(held.input).toBe('wait your turn');
      expect(held.messages?.at(-1)).toMatchObject({
        role: 'user',
        content: 'wait your turn',
        deliveryNotice: { state: 'not-sent' },
      });
      expect(await outboundDispatch.snapshot()).toEqual([]);
    },
  );

  it('a Station refusal lets the row go and retains its not-sent bubble', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ChatHttpError(400, 'Refused'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(chat, 'codex', undefined, 'refuse me');
    });
    expect(await outboundDispatch.snapshot()).toEqual([]);
    expect(activeChatsStore.getSnapshot()[chat]?.input).toBe('refuse me');
    expect(
      activeChatsStore.getSnapshot()[chat]?.messages?.at(-1),
    ).toMatchObject({
      role: 'user',
      content: 'refuse me',
      deliveryNotice: { state: 'not-sent' },
    });
  });

  it('storage unavailable: still sends, and never claims the draft is safe to drop', async () => {
    _setOutboundQueueStorage({
      getItem: async () => {
        throw new Error('no IndexedDB');
      },
      setItem: async () => {
        throw new Error('no IndexedDB');
      },
      updateItem: async () => {
        throw new Error('no IndexedDB');
      },
    });
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    const onDurable = vi.fn();
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        undefined,
        'no disk',
        undefined,
        undefined,
        undefined,
        {
          onDurable,
        },
      );
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(onDurable).not.toHaveBeenCalled();
  });

  it('a stuck outbox write does not hold the send: it goes after the bound, and the draft is kept', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    _setOutboundQueueStorage({
      getItem: async () => undefined,
      setItem: () => new Promise<void>(() => {}),
      updateItem: () => new Promise<void>(() => {}),
    });
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    const onDurable = vi.fn();
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current(
        chat,
        'codex',
        undefined,
        'stuck disk',
        undefined,
        undefined,
        undefined,
        { onDurable },
      );
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
      await pending;
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(onDurable).not.toHaveBeenCalled();
  });

  it('a replay is sent under the conversation its row recorded, not one the chat learned since', async () => {
    activeChatsStore.updateChat(chat, {
      conversationId: 'conversation-learned-later',
    });
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        'conversation-the-row-recorded',
        'replayed',
        undefined,
        undefined,
        'replay-key',
        {
          skipInMemoryQueueOnBusy: true,
          dispatch: { indeterminate: async () => 'applied' as const },
        },
      );
    });
    expect(sendExecutionMessageMock.mock.calls[0]?.[1]).toMatchObject({
      conversationId: 'conversation-the-row-recorded',
      clientTurnId: 'replay-key',
    });
  });

  it('a resend of a key the outbox holds as possibly started is not sent', async () => {
    const earlier = await outboundDispatch.beginLive({
      clientTurnId: 'possibly-started',
      sessionId: chat,
      agentSlug: 'codex',
      content: 'once only',
    });
    await earlier.indeterminate('Station could not confirm the start.');
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let sent: unknown;
    const onAdmission = vi.fn();
    await act(async () => {
      sent = await result.current(
        chat,
        'codex',
        undefined,
        'once only',
        undefined,
        undefined,
        'possibly-started',
        { onAdmission },
      );
    });
    expect(sent).toBe(false);
    // Never "not sent": a caller told that would offer a second send.
    expect(onAdmission).toHaveBeenCalledWith('indeterminate');
    expect(onAdmission).not.toHaveBeenCalledWith('not-invoked');
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[chat]?.input).toBe('');
  });

  it('sending a message that was discarded puts its text back in the composer, never loses it, and sends nothing', async () => {
    await outboundDispatch.syncHeld([
      {
        clientTurnId: 'discarded-key',
        sessionId: chat,
        agentSlug: 'codex',
        content: 'changed my mind',
      },
    ]);
    await outboundDispatch.discard('discarded-key');
    const onAdmission = vi.fn();
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        undefined,
        'changed my mind',
        undefined,
        undefined,
        'discarded-key',
        { onAdmission },
      );
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(activeChatsStore.getSnapshot()[chat]?.input).toBe('changed my mind');
    expect(onAdmission).toHaveBeenCalledWith('not-invoked');
  });

  /** An in-memory outbox whose next write runs `before` first, once. */
  function armableStorage() {
    const values = new Map<string, unknown>();
    let before: (() => Promise<void> | void) | undefined;
    _setOutboundQueueStorage({
      getItem: async (key) => values.get(key),
      setItem: async (key, next) => {
        values.set(key, next);
      },
      updateItem: async (key, updater) => {
        const hook = before;
        before = undefined;
        await hook?.();
        values.set(key, updater(values.get(key)));
      },
    });
    return {
      arm: (hook: () => Promise<void> | void) => {
        before = hook;
      },
    };
  }

  it('a discarded message resent over a newer draft keeps that draft and carries the text in the notice', async () => {
    const storage = armableStorage();
    await outboundDispatch.syncHeld([
      {
        clientTurnId: 'discarded-over-draft',
        sessionId: chat,
        agentSlug: 'codex',
        content: 'the old words',
      },
    ]);
    await outboundDispatch.discard('discarded-over-draft');
    // The user starts a new draft while the outbox is being written.
    storage.arm(() => {
      activeChatsStore.updateChat(chat, { input: 'a newer draft' });
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        undefined,
        'the old words',
        undefined,
        undefined,
        'discarded-over-draft',
      );
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('a newer draft');
    const notice = state?.ephemeralMessages?.find(
      (message) =>
        message.role === 'system' &&
        String(message.content).includes('discarded'),
    );
    expect(String(notice?.content)).toContain('the old words');
    expect(String(notice?.content)).not.toContain('back in the composer');
  });

  it('an offline send of a discarded message is not reported as "Send unavailable"; its text comes back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const storage = armableStorage();
    await outboundDispatch.syncHeld([
      {
        clientTurnId: 'discarded-offline',
        sessionId: chat,
        agentSlug: 'codex',
        content: 'once more',
      },
    ]);
    await outboundDispatch.discard('discarded-offline');
    // The durable write outlasts its bound, so the send goes without a row
    // and, offline, reaches the queue's enqueue, which refuses the key.
    storage.arm(
      () => new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
    );
    sendExecutionMessageMock.mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );
    const onAdmission = vi.fn();
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current(
        chat,
        'codex',
        undefined,
        'once more',
        undefined,
        undefined,
        'discarded-offline',
        { onAdmission },
      );
      await vi.advanceTimersByTimeAsync(3_500);
    });
    await act(async () => {
      await pending;
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.error ?? '').not.toContain('Send unavailable');
    expect(state?.status).toBe('idle');
    expect(state?.input).toBe('once more');
    // Not shown as sent: no bubble for it, and no turn awaited.
    expect(
      state?.messages?.some(
        (message) => message.clientId === 'discarded-offline',
      ),
    ).toBe(false);
    expect(state?.pendingClientTurnId).toBeUndefined();
    expect(onAdmission).toHaveBeenCalledWith('not-invoked');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(await outboundDispatch.snapshot()).toEqual([]);
  });

  it('an offline send of a message already delivered says so, is not "Send unavailable", and is not queued', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const storage = armableStorage();
    const delivered = await outboundDispatch.beginLive({
      clientTurnId: 'delivered-offline',
      sessionId: chat,
      agentSlug: 'codex',
      content: 'done already',
    });
    await delivered.accepted();
    storage.arm(
      () => new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
    );
    sendExecutionMessageMock.mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );
    const onAdmission = vi.fn();
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current(
        chat,
        'codex',
        undefined,
        'done already',
        undefined,
        undefined,
        'delivered-offline',
        { onAdmission },
      );
      await vi.advanceTimersByTimeAsync(3_500);
    });
    await act(async () => {
      await pending;
    });
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.error ?? '').not.toContain('Send unavailable');
    expect(state?.status).toBe('idle');
    expect(
      state?.ephemeralMessages?.some((message) =>
        String(message.content).includes('already delivered'),
      ),
    ).toBe(true);
    expect(onAdmission).toHaveBeenCalledWith('accepted');
    // Not shown as a fresh send: its bubble goes and no turn is awaited.
    expect(
      state?.messages?.some(
        (message) => message.clientId === 'delivered-offline',
      ),
    ).toBe(false);
    expect(state?.pendingClientTurnId).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(await outboundDispatch.snapshot()).toEqual([]);
  });

  it('sending a message already delivered sends nothing and says it was delivered', async () => {
    const delivered = await outboundDispatch.beginLive({
      clientTurnId: 'delivered-key',
      sessionId: chat,
      agentSlug: 'codex',
      content: 'done already',
    });
    await delivered.accepted();
    const onAdmission = vi.fn();
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(
        chat,
        'codex',
        undefined,
        'done already',
        undefined,
        undefined,
        'delivered-key',
        { onAdmission },
      );
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    expect(onAdmission).toHaveBeenCalledWith('accepted');
  });

  it('a slow answer: Station is asked, and the bubble reads received while the request is still out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let answer!: (value: unknown) => void;
    sendExecutionMessageMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    getTurnDeliveryMock.mockImplementation(
      async (_apiBase, conversationId, clientTurnId) => ({
        outcome: 'received',
        conversationId,
        clientTurnId,
      }),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current(chat, 'codex', undefined, 'slow start');
      await vi.advanceTimersByTimeAsync(0);
    });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
      clientTurnId: string;
      conversationId: string;
    };
    const bubble = () =>
      activeChatsStore
        .getSnapshot()
        [chat]!.messages!.find((message) => message.role === 'user')!;
    expect(
      messageDeliveryStateFor(activeChatsStore.getSnapshot()[chat], bubble()),
    ).toBe('sending');
    expect(getTurnDeliveryMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(getTurnDeliveryMock).toHaveBeenCalledWith(
      'http://api.test',
      body.conversationId,
      body.clientTurnId,
      { projectSlug: 'station' },
    );
    expect(
      messageDeliveryStateFor(activeChatsStore.getSnapshot()[chat], bubble()),
    ).toBe('received');
    // The durable row remembers the answer for a relaunch.
    expect((await outboundDispatch.snapshot())[0]).toMatchObject({
      deliveryCheck: { outcome: 'received' },
    });
    await act(async () => {
      answer(receipt());
      await pending;
    });
    expect(
      messageDeliveryStateFor(activeChatsStore.getSnapshot()[chat], bubble()),
    ).toBe('delivered');
  });

  it.each([
    'lookup',
    'turn-started',
    'during-release',
    'newer-send',
    'other-key',
    'unkeyed-turn',
    'received',
    'indeterminate',
    'unknown',
    'late-received',
    'late-unknown',
    'late-not-received',
  ] as const)(
    'a late transport failure respects the exact send evidence (%s)',
    async (witness) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const storage =
        witness === 'during-release' ? armableStorage() : undefined;
      let rejectSend!: (reason: Error) => void;
      sendExecutionMessageMock.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectSend = reject;
          }),
      );
      let resolveLookup: (() => void) | undefined;
      getTurnDeliveryMock.mockImplementation(
        (_apiBase, conversationId, clientTurnId) => {
          const outcome = witness.startsWith('late-')
            ? witness.slice('late-'.length)
            : ['received', 'indeterminate', 'unknown'].includes(witness)
              ? witness
              : 'started';
          const answer = { outcome, conversationId, clientTurnId };
          return witness.startsWith('late-')
            ? new Promise((resolve) => {
                resolveLookup = () => resolve(answer);
              })
            : Promise.resolve(answer);
        },
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      let pending!: Promise<unknown>;
      const onAdmission = vi.fn();
      await act(async () => {
        pending = result.current(
          chat,
          'codex',
          undefined,
          'delivered before the response',
          undefined,
          undefined,
          undefined,
          { onAdmission },
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
        clientTurnId: string;
      };
      const observeStart = (clientTurnId: string | null = body.clientTurnId) =>
        handleTurnStartedEvent({
          provider: 'codex',
          threadId: chat,
          turnId: 'provider-turn-1',
          eventId: 'started-event',
          createdAt: '2026-10-16T03:00:00.000Z',
          method: 'turn.started',
          ...(clientTurnId ? { clientTurnId } : {}),
          prompt: 'delivered before the response',
        });
      const newerController = new AbortController();
      await act(async () => {
        if (witness === 'lookup' || witness === 'newer-send') {
          await vi.advanceTimersByTimeAsync(5_000);
          expect(
            activeChatsStore.getSnapshot()[chat]?.deliveryChecks?.[
              body.clientTurnId
            ],
          ).toBe('started');
          activeChatsStore.updateChat(chat, { status: 'idle' });
        } else if (
          witness === 'received' ||
          witness === 'indeterminate' ||
          witness === 'unknown'
        ) {
          await vi.advanceTimersByTimeAsync(5_000);
        } else if (witness.startsWith('late-')) {
          await vi.advanceTimersByTimeAsync(5_000);
          expect(resolveLookup).toBeDefined();
          observeStart();
          resolveLookup!();
          await vi.advanceTimersByTimeAsync(0);
          expect(
            activeChatsStore.getSnapshot()[chat]?.deliveryChecks?.[
              body.clientTurnId
            ],
          ).toBe('started');
        } else if (witness === 'turn-started') {
          observeStart();
        } else if (witness === 'during-release') {
          storage!.arm(observeStart);
        } else if (witness === 'unkeyed-turn') {
          observeStart(null);
        } else {
          observeStart('other-key');
        }
        if (witness === 'newer-send')
          activeChatsStore.updateChat(chat, {
            status: 'sending',
            abortController: newerController,
            pendingClientTurnId: 'newer-key',
            sendAwaitingTurnStart: true,
            input: 'newer draft',
          });
      });
      let outcome: unknown;
      await act(async () => {
        rejectSend(new TypeError('Failed to fetch'));
        outcome = await pending;
      });
      const delivered =
        witness.startsWith('late-') ||
        ['lookup', 'turn-started', 'during-release', 'newer-send'].includes(
          witness,
        );
      const state = activeChatsStore.getSnapshot()[chat];
      expect(outcome).toBe(delivered);
      expect(state?.status).toBe(
        !delivered ? 'queued' : witness === 'lookup' ? 'idle' : 'sending',
      );
      if (delivered) {
        expect(await outboundDispatch.snapshot()).toEqual([]);
        expect((await outboundDispatch.retiredKeys()).accepted).toContain(
          body.clientTurnId,
        );
        await outboundDispatch.flush(async () => {
          throw new Error('Delivered message must not be resent');
        });
      } else {
        expect(await outboundDispatch.snapshot()).toEqual([
          expect.objectContaining({
            clientTurnId: body.clientTurnId,
            status: 'invoking',
          }),
        ]);
      }
      if (witness === 'newer-send')
        expect(state).toMatchObject({
          abortController: newerController,
          pendingClientTurnId: 'newer-key',
          sendAwaitingTurnStart: true,
          input: 'newer draft',
        });
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
      expect(onAdmission).toHaveBeenCalledWith('accepted');
    },
  );

  it("records this window's own send, and whether it was saved on the device, until Station starts it", async () => {
    let answer!: (value: unknown) => void;
    sendExecutionMessageMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current(chat, 'codex', undefined, 'mine');
      await vi.waitFor(() =>
        expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1),
      );
    });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
      clientTurnId: string;
    };
    const state = () => activeChatsStore.getSnapshot()[chat];
    expect(state()?.localSendKeys).toEqual([body.clientTurnId]);
    // Its outbox row was written before the request.
    expect(state()?.durableClientTurnId).toBe(body.clientTurnId);
    await act(async () => {
      answer(receipt());
      await pending;
    });
    // Started: delivered for good, never "Not confirmed" later.
    expect(state()?.localSendKeys).toEqual([]);
  });

  it('a definitive starting-session refusal clears its earlier received observation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let refuse!: (error: unknown) => void;
    sendExecutionMessageMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    getTurnDeliveryMock.mockImplementation(
      async (_apiBase, conversationId, clientTurnId) => ({
        outcome: 'received',
        conversationId,
        clientTurnId,
      }),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current(chat, 'codex', undefined, 'slow session');
      await vi.advanceTimersByTimeAsync(5_000);
    });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
      clientTurnId: string;
    };
    // Station held the claim while the session started: it read received.
    expect(activeChatsStore.getSnapshot()[chat]?.deliveryChecks).toMatchObject({
      [body.clientTurnId]: 'received',
    });
    await act(async () => {
      refuse(
        new ChatHttpError(409, 'Still starting', 'provider_session_starting'),
      );
      await pending;
    });
    // The newer definitive refusal outranks the earlier received observation.
    expect(
      activeChatsStore.getSnapshot()[chat]?.deliveryChecks?.[body.clientTurnId],
    ).toBeUndefined();
    expect(activeChatsStore.getSnapshot()[chat]?.input).toBe('slow session');
    expect(activeChatsStore.getSnapshot()[chat]?.queuedMessages).toEqual([]);
    expect(await outboundDispatch.snapshot()).toEqual([]);
  });

  it('a resend of a key drops the earlier "received": a refusal lost in transit does not label the lookup-driven resend', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let lose!: (error: unknown) => void;
    sendExecutionMessageMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          lose = reject;
        }),
    );
    getTurnDeliveryMock.mockImplementation(
      async (_apiBase, conversationId, clientTurnId) => ({
        outcome: 'received',
        conversationId,
        clientTurnId,
      }),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let first!: Promise<unknown>;
    await act(async () => {
      first = result.current(chat, 'codex', undefined, 'refusal lost');
      // The request goes out after the outbox write and lazy imports.
      await vi.waitFor(() =>
        expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1),
      );
      await vi.advanceTimersByTimeAsync(5_000);
    });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1] as {
      clientTurnId: string;
    };
    // Station's refusal never arrives: the request just fails.
    await act(async () => {
      lose(new TypeError('Failed to fetch'));
      await first;
    });
    const bubble = () =>
      activeChatsStore
        .getSnapshot()
        [chat]!.messages!.find(
          (message) =>
            message.role === 'user' && message.clientId === body.clientTurnId,
        )!;
    // The earlier attempt's answer is still on record.
    expect(
      activeChatsStore.getSnapshot()[chat]?.deliveryChecks?.[body.clientTurnId],
    ).toBe('received');
    // Station says it never got it: the outbox resends it under the same key.
    await outboundDispatch.reconcile(
      async (turn) => ({
        outcome: 'not-received',
        conversationId: turn.conversationId!,
        clientTurnId: turn.clientTurnId,
      }),
      { station: hostStation },
    );
    let answer!: (value: unknown) => void;
    sendExecutionMessageMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    let resend!: Promise<unknown>;
    await act(async () => {
      resend = result.current(
        chat,
        'codex',
        undefined,
        'refusal lost',
        undefined,
        undefined,
        body.clientTurnId,
        {
          skipInMemoryQueueOnBusy: true,
          dispatch: { indeterminate: async () => 'applied' as const },
        },
      );
      await vi.waitFor(() =>
        expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2),
      );
    });
    // The resend is on its way, not something Station already has.
    expect(
      activeChatsStore.getSnapshot()[chat]?.deliveryChecks?.[body.clientTurnId],
    ).toBeUndefined();
    expect(
      messageDeliveryStateFor(activeChatsStore.getSnapshot()[chat], bubble()),
    ).toBe('sending');
    await act(async () => {
      answer(receipt());
      await resend;
    });
    expect(
      messageDeliveryStateFor(activeChatsStore.getSnapshot()[chat], bubble()),
    ).toBe('delivered');
  });
});

/**
 * A message Station composed (Continue after a restart) is sent under its own
 * key and is not the composer's: the person's draft and attachments stay, a
 * refusal puts nothing in the composer, and a running turn sends nothing.
 */
describe('useSendMessage: a composed message leaves the composer alone', () => {
  const KEY = 'continue-interrupted:turn-boundary:1';
  const draftFile = {
    id: 'draft-file',
    name: 'notes.txt',
    type: 'text/plain',
    size: 5,
    data: 'data:text/plain;base64,aGVsbG8=',
  };
  // A completed upload the composer holds: an ordinary send would carry it
  // as a staged reference.
  const draftStage = {
    clientAttachmentId: 'draft-file',
    name: 'notes.txt',
    mimeType: 'text/plain',
    size: 5,
    state: 'complete' as const,
    progress: 1,
    stageId: 'stage-1',
    delivery: 'staged' as const,
    reference: {
      stageId: 'stage-1',
      clientAttachmentId: 'draft-file',
      source: 'current-composer' as const,
      kind: 'file' as const,
      name: 'notes.txt',
      mimeType: 'text/plain' as const,
      size: 5,
      digest: `sha256-${'a'.repeat(64)}` as const,
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
  };
  const composed = (send: ReturnType<typeof useSendMessage>) =>
    send(chat, 'codex', undefined, 'Continue please', [], undefined, KEY, {
      preserveComposer: true,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    memoryStorage();
    activeChatsStore.initChat(chat, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'New chat',
      projectSlug: 'station',
    });
    activeChatsStore.updateChat(chat, {
      input: 'my unsent draft',
      attachments: [draftFile],
      attachmentStages: [draftStage as never],
    });
  });
  afterEach(() => {
    _resetOutboundQueueStorage();
    noteCurrentStation(undefined);
    activeChatsStore.removeChat(chat);
  });

  it('sends under its key and keeps the draft and its attachments', async () => {
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await composed(result.current);
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    const body = sendExecutionMessageMock.mock.calls[0]?.[1];
    expect(body).toMatchObject({
      message: 'Continue please',
      clientTurnId: KEY,
    });
    // The composer's staged file is not part of it.
    expect(body.attachments ?? []).toEqual([]);
    expect(body).not.toHaveProperty('attachmentRefs');
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('my unsent draft');
    expect(state?.attachments).toEqual([draftFile]);
    expect(state?.attachmentStages).toEqual([draftStage]);
  });

  it('a refusal gives back nothing the person removed while it was in flight', async () => {
    sendExecutionMessageMock.mockImplementationOnce(async () => {
      activeChatsStore.updateChat(chat, {
        input: '',
        attachments: [],
        attachmentStages: [],
      });
      throw new ChatHttpError(400, 'Refused');
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await composed(result.current);
    });
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('');
    expect(state?.attachments).toEqual([]);
    expect(state?.attachmentStages).toEqual([]);
  });

  it('control: an ordinary send of the same text takes the composer with it', async () => {
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await result.current(chat, 'codex', undefined, 'Continue please', []);
    });
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('');
    expect(state?.attachments).toEqual([]);
  });

  it('a refusal puts nothing in an empty composer', async () => {
    activeChatsStore.updateChat(chat, { input: '', attachments: [] });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ChatHttpError(400, 'Refused'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await composed(result.current);
    });
    expect(activeChatsStore.getSnapshot()[chat]?.input).toBe('');
  });

  it('a visual skill selection in the composer neither blocks nor joins it', async () => {
    activeChatsStore.updateChat(chat, { skillExperienceDraftInvalid: true });
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await composed(result.current);
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(sendExecutionMessageMock.mock.calls[0]?.[1]).not.toHaveProperty(
      'skillExperience',
    );
    expect(
      activeChatsStore.getSnapshot()[chat]?.skillExperienceDraftInvalid,
    ).toBe(true);
  });

  it('a discarded Continue puts nothing in the composer and says only that it was not sent', async () => {
    activeChatsStore.updateChat(chat, { input: '', attachments: [] });
    await outboundDispatch.syncHeld([
      {
        clientTurnId: KEY,
        sessionId: chat,
        agentSlug: 'codex',
        content: 'Continue please',
      },
    ]);
    await outboundDispatch.discard(KEY);
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await composed(result.current);
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('');
    expect(state?.ephemeralMessages?.at(-1)?.content).toBe(
      'This message was discarded, so it was not sent.',
    );
  });

  // The outbox flush's replay call (useOutboundQueueFlush): the row's key,
  // a dispatch claim, and no preserveComposer.
  const replay = (send: ReturnType<typeof useSendMessage>) =>
    send(chat, 'codex', undefined, 'Continue please', [], undefined, KEY, {
      skipInMemoryQueueOnBusy: true,
      dispatch: { indeterminate: async () => 'applied' as const },
    });

  it('an outbox replay of a Continue keeps the composer out', async () => {
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await replay(result.current);
    });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1];
    expect(body).toMatchObject({ clientTurnId: KEY });
    expect(body).not.toHaveProperty('attachmentRefs');
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('my unsent draft');
    expect(state?.attachmentStages).toEqual([draftStage]);
  });

  it('a refused outbox replay of a Continue puts nothing in an empty composer', async () => {
    activeChatsStore.updateChat(chat, { input: '' });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ChatHttpError(400, 'Refused'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    // A replay's refusal goes back to the flush that owns the row.
    await act(async () => {
      await replay(result.current).catch(() => undefined);
    });
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('');
    expect(state?.attachmentStages).toEqual([draftStage]);
  });

  // The same replay call for a message the person sent earlier (no Continue
  // key): by now the composer holds whatever they have typed and staged since.
  const replayOrdinary = (send: ReturnType<typeof useSendMessage>) =>
    send(
      chat,
      'codex',
      undefined,
      'sent while offline',
      undefined,
      undefined,
      'ordinary-outbox-key',
      {
        skipInMemoryQueueOnBusy: true,
        dispatch: { indeterminate: async () => 'applied' as const },
      },
    );

  it('an outbox replay of an earlier message leaves the newer draft and its staged files, and sends neither', async () => {
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    let outcome: unknown;
    await act(async () => {
      outcome = await replayOrdinary(result.current);
    });
    expect(outcome).toMatchObject({ kind: 'accepted' });
    const body = sendExecutionMessageMock.mock.calls[0]?.[1];
    expect(body).toMatchObject({
      message: 'sent while offline',
      clientTurnId: 'ordinary-outbox-key',
    });
    // The composer's staged file belongs to the next message, not this one.
    expect(body.attachments ?? []).toEqual([]);
    expect(body).not.toHaveProperty('attachmentRefs');
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('my unsent draft');
    expect(state?.attachments).toEqual([draftFile]);
    expect(state?.attachmentStages).toEqual([draftStage]);
  });

  it.each([
    ['Station refuses it', () => new ChatHttpError(400, 'Refused')],
    ['no answer comes back', () => new TypeError('Failed to fetch')],
  ])(
    'an outbox replay of an earlier message leaves the newer draft and its staged files when %s',
    async (_why, failure) => {
      sendExecutionMessageMock.mockRejectedValueOnce(failure());
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      // A replay's failure goes back to the flush that owns the row.
      await act(async () => {
        await replayOrdinary(result.current).catch(() => undefined);
      });
      expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
      expect(sendExecutionMessageMock.mock.calls[0]?.[1]).not.toHaveProperty(
        'attachmentRefs',
      );
      const state = activeChatsStore.getSnapshot()[chat];
      expect(state?.input).toBe('my unsent draft');
      expect(state?.attachments).toEqual([draftFile]);
      expect(state?.attachmentStages).toEqual([draftStage]);
    },
  );

  it('a failed outbox replay of an earlier message puts its text in no empty composer: the outbox row still holds it', async () => {
    activeChatsStore.updateChat(chat, {
      input: '',
      attachments: [],
      attachmentStages: [],
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ChatHttpError(400, 'Refused'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await replayOrdinary(result.current).catch(() => undefined);
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(1);
    expect(activeChatsStore.getSnapshot()[chat]?.input).toBe('');
  });

  it('kept while offline and refused because somebody else is here: it waits, and goes once when its writer is back', async () => {
    await outboundDispatch.enqueue({
      clientTurnId: 'kept-key',
      sessionId: chat,
      agentSlug: 'codex',
      content: 'sent while offline',
    });
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ChatHttpError(
        409,
        'Somebody else is signed in now.',
        'written_for_somebody_else',
      ),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    const pass = () =>
      act(async () => {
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
    await pass();
    expect(await outboundDispatch.snapshot()).toEqual([
      expect.objectContaining({
        clientTurnId: 'kept-key',
        content: 'sent while offline',
        status: 'pending',
      }),
    ]);
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.status).toBe('idle');
    expect(state?.input).toBe('my unsent draft');
    expect(state?.ephemeralMessages ?? []).toEqual([]);
    const later = Date.now() + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await pass();
      await pass();
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
    expect(
      sendExecutionMessageMock.mock.calls.map(
        ([, body]) => (body as { clientTurnId: string }).clientTurnId,
      ),
    ).toEqual(['kept-key', 'kept-key']);
  });

  it.each([
    ['unclassified', undefined],
    ['agent_configuration_changed', 'conflict'],
    ['agent_start_cancelled', 'cancelled'],
    ['provider_model_unavailable', 'model_unavailable'],
  ] as const)(
    'outbox flush: %s keeps the queued message separate from the newer draft and files',
    async (code, kind) => {
      const stored = new Map<string, unknown>();
      memoryStorage(stored);
      await outboundDispatch.enqueue({
        clientTurnId: 'flushed-key',
        sessionId: chat,
        agentSlug: 'codex',
        content: 'sent while offline',
      });
      sendExecutionMessageMock.mockRejectedValueOnce(
        kind
          ? new ChatHttpError(
              new StationHttpError(400, 'Refused', {
                code,
                kind,
                failurePhase: 'refused',
              }),
              true,
            )
          : new ChatHttpError(400, 'Refused'),
      );
      const { result } = renderHook(() => useSendMessage('http://api.test'));
      await act(async () => {
        // The flush hook's transport (useOutboundQueueFlush), with the queue's
        // own claim.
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
      const body = sendExecutionMessageMock.mock.calls[0]?.[1];
      expect(body).toMatchObject({
        message: 'sent while offline',
        clientTurnId: 'flushed-key',
      });
      expect(body).not.toHaveProperty('attachmentRefs');
      // The row still holds the message; the composer was never part of it.
      expect(await outboundDispatch.snapshot()).toEqual([
        expect.objectContaining({
          clientTurnId: 'flushed-key',
          content: 'sent while offline',
        }),
      ]);
      if (kind) {
        // Reopen the saved queue without the previous renderer's live claims.
        memoryStorage(stored);
        expect((await outboundDispatch.snapshot())[0]).toMatchObject({
          status: 'failed',
          refusalCode: code,
        });
        await expect(outboundDispatch.retry('flushed-key')).rejects.toThrow(
          'Send it again as a new message',
        );
        const replay = vi.fn(async () => ({ kind: 'not-invoked' as const }));
        await outboundDispatch.flush(replay);
        expect(replay).not.toHaveBeenCalled();
      }
      const state = activeChatsStore.getSnapshot()[chat];
      expect(state?.input).toBe('my unsent draft');
      expect(state?.attachments).toEqual([draftFile]);
      expect(state?.attachmentStages).toEqual([draftStage]);
    },
  );

  it('a Retry of a refused Continue keeps the composer out', async () => {
    sendExecutionMessageMock.mockRejectedValueOnce(
      new ChatHttpError(400, 'Refused'),
    );
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await composed(result.current);
    });
    const retry = activeChatsStore
      .getSnapshot()
      [chat]?.messages?.find((message) => message.action?.label === 'Retry');
    expect(retry).toBeDefined();
    sendExecutionMessageMock.mockResolvedValueOnce(receipt());
    await act(async () => {
      await retry?.action?.handler();
    });
    expect(sendExecutionMessageMock).toHaveBeenCalledTimes(2);
    const body = sendExecutionMessageMock.mock.calls[1]?.[1];
    expect(body).toMatchObject({ clientTurnId: KEY });
    expect(body).not.toHaveProperty('attachmentRefs');
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.input).toBe('my unsent draft');
    expect(state?.attachmentStages).toEqual([draftStage]);
  });

  it('while a turn is running it is neither sent, steered nor queued', async () => {
    activeChatsStore.updateChat(chat, {
      status: 'sending',
      abortController: new AbortController(),
    });
    const { result } = renderHook(() => useSendMessage('http://api.test'));
    await act(async () => {
      await composed(result.current);
    });
    expect(sendExecutionMessageMock).not.toHaveBeenCalled();
    const state = activeChatsStore.getSnapshot()[chat];
    expect(state?.queuedMessages ?? []).toEqual([]);
    expect(state?.input).toBe('my unsent draft');
  });
});
