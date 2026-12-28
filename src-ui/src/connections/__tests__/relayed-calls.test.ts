// @vitest-environment jsdom
/**
 * Every call a chat on a paired Station makes, held against the list of such
 * calls (`station-connection-calls.ts`). One that the list doesn't name gets no
 * answer, and only somebody who opens such a chat would notice.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  cancelAttachmentStage,
  cancelConversationInboxEntry,
  fetchRuntimeEventContent,
  getAttachmentStagingCapability,
  getConversationTurnDirectory,
  getConversationUsageTree,
  getOrchestrationConversationEventWindow,
  getOrchestrationSessionDetailWindow,
  getOrchestrationSessionEventWindow,
  listConversationInbox,
  prepareAttachmentStage,
  reconcileAttachmentStages,
  setClientCredentialResolver,
  submitConversationSteer,
  updateConversationQueue,
} from '@kontourai/station-sdk/client';
import { resolveConversationOpen } from '@kontourai/station-sdk/conversation-open';
import { getInputReplyContext } from '@kontourai/station-sdk/input-reply';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { classifyPeerChatOperation } from '../../../../src-server/routes/environments/peer-chat-policy.js';
import { stationMayCall } from '../../../../src-server/security/station-connection-calls.js';
import { createConversationTransport } from '../../components/conversation/conversation-transport';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { openRelayedChatFeed } from '../../hooks/orchestration/relayedChatFeed';
import { viewRelayedChat } from '../../hooks/orchestration/streamQueryClientRegistry';
import type { StationConnection } from '../station-connection';

const SOURCE = 'https://source.test';
const BASE = `${SOURCE}/api/environments/peers/studio/chat-api`;
const requestScope = { apiBase: SOURCE, authorityKey: 'owner' };
const opts = { requestScope } as never;
const station = {
  routeKind: 'relay',
  environmentId: 'studio',
  stationName: 'Studio',
  runtimeKey: 'studio',
  targetApiBase: BASE,
  requestScope,
  binding: {
    version: 1,
    environmentId: 'studio',
    stationName: 'Studio',
    affinity: {
      kind: 'peer',
      sourceEnvironmentId: 'source',
      sourceConnectionId: 'device',
      principalNamespace: 'delegation',
    },
  },
  capabilities: new Proxy({}, { get: () => ({ state: 'allowed' }) }),
  isCurrent: () => true,
} as unknown as StationConnection;

/** What was asked, and what of it the list doesn't name. */
let asked: string[];
let unlisted: string[];
beforeEach(() => {
  asked = [];
  unlisted = [];
  setClientCredentialResolver(() => ({
    origin: SOURCE,
    requestAuthority: { ...requestScope, isCurrent: () => true },
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined;
      const url = new URL(request?.url ?? String(input));
      const method = init?.method ?? request?.method ?? 'GET';
      if (url.pathname.includes('/chat-api/')) {
        const path = `/${url.pathname.split('/chat-api/')[1]}`;
        const call = `${method} ${path}${url.search}`;
        asked.push(call);
        const sent = classifyPeerChatOperation(method, path, url.search);
        if (
          !sent ||
          !stationMayCall({
            method,
            path: decodeURIComponent(sent.path),
            query: new URLSearchParams(sent.query),
            scope: 'orchestration:read orchestration:operate',
          })
        )
          unlisted.push(call);
      }
      return new Response('{}', { status: 500 });
    }),
  );
});
afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

const reference = {
  threadId: 'session:1',
  requestId: 'request-1',
  requestEventId: 'event-1',
} as never;
const id = 'conversation:1';
const actions: Record<
  string,
  (transport: ReturnType<typeof createConversationTransport>) => unknown
> = {
  continue: (t) => t.continue(id, { message: 'x', clientTurnId: 'k' } as never),
  send: (t) =>
    t.send({ message: 'x', clientTurnId: 'k' } as never, undefined as never),
  stop: (t) => t.stop({ threadId: 'session:1' } as never),
  answer: (t) =>
    t.answer({
      threadId: 'session:1',
      requestId: 'request-1',
      decision: 'accept',
    } as never),
  inspectApproval: (t) => t.inspectApproval(reference),
  steer: (t) =>
    t.steer({
      threadId: 'session:1',
      message: 'x',
      clientInputId: 'k',
    } as never),
  recheckDelivery: (t) => t.recheckDelivery(id, 'k'),
};

describe('what a chat on a paired Station does', () => {
  const transport = () => createConversationTransport(station);
  test('every action is tried here', () => {
    expect(Object.keys(transport()).sort()).toEqual(
      Object.keys(actions).sort(),
    );
  });
  test.each(Object.keys(actions))('%s', async (name) => {
    await Promise.resolve(actions[name]!(transport())).catch(() => {});
    expect(asked).not.toEqual([]);
    expect(unlisted).toEqual([]);
  });
});

test.each([
  ['the opened chat', () => resolveConversationOpen(id, BASE, opts)],
  [
    'its events',
    () =>
      getOrchestrationConversationEventWindow(
        BASE,
        id,
        { cursor: 'c', turnLimit: 10, direction: 'newest' },
        opts,
      ),
  ],
  [
    'the events of one session',
    () =>
      getOrchestrationSessionEventWindow(
        BASE,
        'session:1',
        { cursor: 'c', turnLimit: 1, direction: 'newest' },
        opts,
      ),
  ],
  [
    'the latest turn of a finished delegate',
    () =>
      getOrchestrationSessionEventWindow(
        BASE,
        'delegate:1',
        { direction: 'newest', turnLimit: 1 },
        opts,
      ),
  ],
  [
    'one session',
    () =>
      getOrchestrationSessionDetailWindow(
        BASE,
        'session:1',
        { cursor: 'c', turnLimit: 1 },
        opts,
      ),
  ],
  ['its turns', () => getConversationTurnDirectory(BASE, id, 'c', opts)],
  [
    'a long output',
    () =>
      fetchRuntimeEventContent(BASE, 'session:1', 'ref', {
        requestScope,
        maxChars: 10,
      } as never),
  ],
  ['its queue', () => listConversationInbox(BASE, id, opts)],
  [
    'a message for the running turn',
    () => submitConversationSteer(BASE, id, { key: 'k', message: 'x' }, opts),
  ],
  [
    'a change to the queue',
    () => updateConversationQueue(BASE, id, { action: 'pause' } as never, opts),
  ],
  [
    'taking a queued message back',
    () => cancelConversationInboxEntry(BASE, id, 'k', opts),
  ],
  ['a question it asks', () => getInputReplyContext(BASE, reference, opts)],
  ['its usage', () => getConversationUsageTree(BASE, id, opts)],
  [
    'whether files can be sent',
    () => getAttachmentStagingCapability(BASE, opts),
  ],
  ['a file to send', () => prepareAttachmentStage(BASE, {} as never, opts)],
  ['which files arrived', () => reconcileAttachmentStages(BASE, [], opts)],
  [
    'a file taken back',
    () =>
      cancelAttachmentStage(
        BASE,
        'stage_01234567-89ab-4cde-8fab-0123456789ab',
        opts,
      ),
  ],
])('it reads or sends %s', async (_what, call) => {
  await (call() as Promise<unknown>).catch(() => {});
  expect(asked).not.toEqual([]);
  expect(unlisted).toEqual([]);
});

test('its live events, on screen and in the background', async () => {
  for (const key of ['plan', 'build'])
    activeChatsStore.initChat(key, {
      stationBinding: station.binding,
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title: key,
      conversationId: key,
      currentSessionId: `${key}:session`,
      orchestrationSessionStarted: true,
      orchestrationTurnOpen: true,
    } as never);
  const leave = viewRelayedChat(BASE, 'plan');
  const feed = openRelayedChatFeed(BASE, station, {
    authentication: 'required',
    requestScope,
    onMessage: () => {},
    onLook: () => {},
  } as never);
  await vi.waitFor(() => expect(asked).toHaveLength(2));
  feed.close();
  leave();
  for (const key of ['plan', 'build']) activeChatsStore.removeChat(key);
  expect(asked.sort()).toEqual([
    'GET /api/orchestration/events?threadId=build%3Asession',
    'GET /api/orchestration/events?threadId=plan%3Asession',
  ]);
  expect(unlisted).toEqual([]);
});

/** Places that hold the address of a paired Station and so can call it. */
test('a new place that can call a paired Station is looked at first', () => {
  const root = join(import.meta.dirname, '../..');
  const places = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(
      (path) =>
        /\.tsx?$/.test(path) && !/__tests__|\.test\.|\.stories\./.test(path),
    )
    .filter((path) =>
      /(?:connection|station|Connection|target)\??\.targetApiBase\b/.test(
        readFileSync(join(root, path), 'utf8'),
      ),
    )
    .map((path) => relative(root, join(root, path)).replaceAll('\\', '/'))
    .sort();
  expect(
    places,
    'Add what this place asks a paired Station for to the calls above, then the place here.',
  ).toEqual(PLACES);
});
const PLACES: string[] = [
  'components/chat-dock/BackgroundDraftStart.tsx',
  'components/chat-dock/ChatDock.tsx',
  'components/chat-dock/ChatDockBody.tsx',
  'components/chat-dock/ConversationOpenRevalidator.tsx',
  'components/chat-dock/backgroundTaskRows.tsx',
  'components/chat-dock/conversationOpenController.ts',
  'components/chat-dock/useChatDockViewModel.ts',
  'components/conversation-stats/chatUsageSource.ts',
  'components/conversation/conversation-transport.ts',
  'components/remote-session/RemoteSessionReader.tsx',
  'components/session-detail/SessionDetail.tsx',
  'connections/station-connection-registry.ts',
  'connections/station-state.ts',
  'connections/use-chat-station-connection.ts',
  'contexts/ManagedPolicyContext.tsx',
  'contexts/work-observation.ts',
  'hooks/OutboundQueueFlushMount.tsx',
  'hooks/orchestration/approvalHandlers.ts',
  'hooks/orchestration/childWorkHandlers.ts',
  'hooks/orchestration/dispatchQueuedMessage.ts',
  'hooks/orchestration/ensureOrchestrationEventStream.ts',
  'hooks/orchestration/hydrateOpenApprovalToasts.ts',
  'hooks/orchestration/relayedChatFeed.ts',
  'hooks/orchestration/sendPendingMessageNow.ts',
  'hooks/orchestration/useActiveChatTranscript.ts',
  'hooks/useActiveChatSessionMessaging.ts',
  'hooks/useConversationInboxSnapshot.ts',
  'hooks/useConversationStartTarget.ts',
  'workspace-panes/agents/DelegateOutcome.tsx',
];
