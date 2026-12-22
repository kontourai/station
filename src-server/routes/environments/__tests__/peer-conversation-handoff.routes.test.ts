import {
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_MESSAGE,
} from '@kontourai/station-contracts/automation';
import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import {
  type ConversationImportRequestV1,
  PEER_CONVERSATION_HANDOFF_ACCESS_CODE,
  PEER_CONVERSATION_HANDOFF_MAX_REQUEST_BYTES,
  PEER_CONVERSATION_HANDOFF_PAIRING_CODE,
  PEER_CONVERSATION_HANDOFF_REFUSAL_CODE,
} from '@kontourai/station-contracts/peer-chat';
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createRemoteStationForwarder } from '../../../services/remote-stations/remote-station-forwarder.js';
import { HOST_STATION_COMPATIBILITY } from '../../../services/ssh/environment-security-service.js';
import { createPeerChatRoutes } from '../peer-chat-routes.js';

const HISTORY: ConversationMessage[] = [
  { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Plan the move.' }] },
  {
    id: 'a1',
    role: 'assistant',
    parts: [
      { type: 'reasoning', text: 'private reasoning' } as never,
      { type: 'text', text: 'Step one, then step two.' },
    ],
  },
  // A tool row has no text to carry; it is counted, not sent.
  { id: 't1', role: 'assistant', parts: [{ type: 'tool-call' } as never] },
];

function fixture(
  options: {
    flags?: Record<string, unknown>;
    handshake?: unknown;
    importReply?: () => Response;
    source?:
      | { agentSlug: string; title: string; messages: ConversationMessage[] }
      | undefined;
    readPatch?: () => Promise<{
      patch: string;
      revision: string;
      current: () => boolean;
    }>;
    readSourceError?: Error;
    isCurrent?: () => boolean;
    owner?: boolean;
    /** This Station serves paired chats; false is a hosted Station. */
    served?: boolean;
    /** Conversations an automation rule started that are held. */
    held?: readonly string[];
    patchPreview?: boolean;
  } = {},
) {
  const peer = {
    environmentId: 'receiver',
    apiBase: 'https://receiver.test',
    credential: 'test-peer',
    scope: 'orchestration:read orchestration:operate',
    label: 'Receiver',
    createdAt: 1,
    updatedAt: 1,
  };
  const peers = { get: vi.fn(() => ({ ...peer })) };
  const readSource = vi.fn(async () => {
    if (options.readSourceError) throw options.readSourceError;
    const source =
      'source' in options
        ? options.source
        : { agentSlug: 'helper', title: 'Move plan', messages: HISTORY };
    return (
      source && {
        ...source,
        completedTurn: {
          threadId: 'source-session',
          turnId: 'source-turn',
          checkpoint: [{ sessionId: 'source-session', sequence: 9 }],
        },
        isCurrent: options.isCurrent ?? (() => true),
      }
    );
  });
  const app = createPeerChatRoutes({
    peers,
    remote: createRemoteStationForwarder({
      peers,
      ssh: { list: () => [], connect: vi.fn() },
    }),
    current: () => true,
    owner: () => options.owner !== false,
    served: options.served !== false,
    handoff: {
      readSource,
      automationChatHold: {
        forConversation: (id) =>
          options.held?.includes(id)
            ? { held: true, taskId: 'rule-task' }
            : undefined,
      },
      readPatch: options.readPatch,
      patchPreview: {
        select: (branches) =>
          options.patchPreview === false
            ? branches.disabled()
            : branches.enabled(),
      },
    },
  });
  const fetch = vi.fn(
    async (input: string | URL | Request, _init?: RequestInit) => {
      if (String(input).endsWith('/.well-known/station/v1'))
        return Response.json(
          options.handshake ?? {
            schemaVersion: 1,
            environmentId: 'receiver',
            authentication: { scheme: 'bearer', protocolVersion: 1 },
            transports: { http: 1, sse: 1, websocket: 1 },
            compatibility: HOST_STATION_COMPATIBILITY,
            capabilities: options.flags ?? {
              conversationStationHandoff: true,
              conversationStationCheckpoint: true,
            },
          },
        );
      return (
        options.importReply?.() ??
        Response.json(
          {
            success: true,
            data: {
              conversationId: 'conversation:import:abc',
              carriedMessages: 2,
              omittedMessages: 0,
              nonTextMessages: 1,
              idempotent: false,
            },
          },
          {
            headers: {
              [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
            },
          },
        )
      );
    },
  );
  vi.stubGlobal('fetch', fetch);
  const call = (
    body: unknown = {
      idempotencyKey: 'key-1',
      conversationId: 'conversation-one',
      targetAgent: 'helper',
      projectSlug: 'receiver-work',
    },
  ) =>
    app.request('/receiver/conversation-handoffs', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });
  const imports = () =>
    fetch.mock.calls.filter(([input]) =>
      String(input).endsWith('/conversation-imports'),
    );
  return { call, fetch, imports, readSource };
}

afterEach(() => vi.unstubAllGlobals());

describe('a chat an automation rule started (#5869)', () => {
  test('is never continued on another Station: refused once its read is confirmed, and nothing reaches the paired Station', async () => {
    const { call, fetch, readSource } = fixture({
      held: ['conversation-one'],
    });
    const response = await call();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      success: false,
      code: AUTOMATION_CHAT_HELD_CODE,
      error: AUTOMATION_CHAT_HELD_MESSAGE,
    });
    expect(readSource).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  test('an ordinary chat still continues, and an unreadable held chat reads as not found', async () => {
    const ordinary = fixture({ held: ['another-chat'] });
    expect((await ordinary.call()).status).toBe(200);
    const unreadable = fixture({
      held: ['conversation-one'],
      source: undefined,
    });
    const response = await unreadable.call();
    expect(response.status).toBe(404);
    expect(unreadable.fetch).not.toHaveBeenCalled();
  });
});

describe('continuing a conversation on a paired Station (source side)', () => {
  test('sends the readable history, text only, to the receiver import with the stored peer credential', async () => {
    const { call, imports, readSource } = fixture();
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: {
        version: 1,
        environmentId: 'receiver',
        conversationId: 'conversation:import:abc',
        carriedMessages: 2,
        omittedMessages: 0,
        nonTextMessages: 1,
        idempotent: false,
      },
    });
    expect(readSource).toHaveBeenCalledWith(
      expect.anything(),
      'conversation-one',
    );
    expect(imports()).toHaveLength(1);
    const [url, init] = imports()[0]!;
    expect(String(url)).toBe(
      'https://receiver.test/agents/helper/conversation-imports',
    );
    expect(new Headers(init!.headers).get('Authorization')).toBe(
      'Bearer test-peer',
    );
    const sent = JSON.parse(String(init!.body)) as ConversationImportRequestV1;
    expect(sent).toEqual({
      version: 1,
      idempotencyKey: 'key-1',
      // Which Station sent it is not claimed: the receiver reads its credential.
      source: {
        conversationId: 'conversation-one',
        title: 'Move plan',
        agent: 'helper',
      },
      projectSlug: 'receiver-work',
      messages: [
        { id: 'u1', role: 'user', text: 'Plan the move.' },
        { id: 'a1', role: 'assistant', text: 'Step one, then step two.' },
      ],
      omittedMessages: 0,
      nonTextMessages: 1,
      shortenedMessages: 0,
    });
  });

  const patch =
    'diff --git a/one.ts b/one.ts\n--- a/one.ts\n+++ b/one.ts\n@@ -1 +1 @@\n-old\n+new\n';
  const review = {
    reviewKey: 'op-1',
    conversationId: 'conversation-one',
    targetAgent: 'helper',
  };

  test('requires Parallel worktree changes before reading a patch or chat for review or transfer', async () => {
    const { call, fetch, readSource } = fixture({ patchPreview: false });
    for (const request of [
      review,
      {
        idempotencyKey: review.reviewKey,
        conversationId: review.conversationId,
        targetAgent: review.targetAgent,
        checkpointDigest: 'a'.repeat(64),
      },
    ]) {
      const reply = await call(request);
      expect(reply.status).toBe(404);
      expect(await reply.json()).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'parallel-worktree',
      });
    }
    expect(readSource).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect((await call()).status).toBe(200);
  });

  test('only the exact reviewed patch can leave after a local review, and an unconfirmed receipt is ambiguous', async () => {
    let currentPatch = patch;
    const readPatch = vi.fn(async () => ({
      patch: currentPatch,
      revision: 'a'.repeat(64),
      current: () => true,
    }));
    const { call, fetch, imports } = fixture({ readPatch });
    const response = await call(review);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(fetch).not.toHaveBeenCalled();
    const { data } = (await response.json()) as {
      data: { patch: string; digest: string };
    };
    expect(data.patch).toEqual(patch);
    const submit = {
      idempotencyKey: review.reviewKey,
      conversationId: review.conversationId,
      targetAgent: review.targetAgent,
      checkpointDigest: data.digest,
    };
    const unconfirmed = await call(submit);
    expect(unconfirmed.status).toBe(502);
    expect(await unconfirmed.json()).toMatchObject({
      outcome: 'indeterminate',
    });
    const sent = JSON.parse(String(imports()[0]![1]?.body));
    expect(sent.checkpoint).toMatchObject({ digest: data.digest, patch });
    expect(JSON.stringify(sent)).not.toContain('source-session');
    currentPatch = patch.replace('+new', '+unreviewed');
    await call(submit);
    const lookup = JSON.parse(String(imports()[1]![1]?.body));
    expect(lookup).toEqual({
      version: 1,
      idempotencyKey: 'op-1',
      source: { conversationId: 'conversation-one', agent: 'helper' },
      lookupCheckpointDigest: data.digest,
    });
  });

  test('an older receiver gets no patch, credential or chat text', async () => {
    const { call, imports } = fixture({
      flags: { conversationStationHandoff: true },
      readPatch: async () => ({
        patch,
        revision: 'a'.repeat(64),
        current: () => true,
      }),
    });
    const reviewed = await call(review);
    const { data } = (await reviewed.json()) as { data: { digest: string } };
    const response = await call({
      idempotencyKey: review.reviewKey,
      conversationId: review.conversationId,
      targetAgent: review.targetAgent,
      checkpointDigest: data.digest,
    });
    expect(response.status).toBe(409);
    expect(imports()).toHaveLength(0);
  });

  test.each([
    patch.replace('+new', '+Authorization: Bearer example'),
    patch.replaceAll('one.ts', '.env.local'),
    `${patch}Binary files a/pic and b/pic differ`,
    `${patch}index aaaaaaa..bbbbbbb 120000`,
    `${patch}${'x'.repeat(12 * 1024)}`,
    '',
  ])(
    'withholds an unsuitable workspace patch before any contact %#',
    async (unsafe) => {
      const { call, fetch } = fixture({
        readPatch: async () => ({
          patch: unsafe,
          revision: 'a'.repeat(64),
          current: () => true,
        }),
      });
      const response = await call(review);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: 'No shareable patch for the last completed turn.',
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  test('checks identity without a bearer and withholds history if the source changed during the handshake', async () => {
    const { call, fetch, imports } = fixture({ isCurrent: () => false });
    const response = await call();
    expect(imports()).toHaveLength(0);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'conversation_handoff_predecessor_busy',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
      new Headers(fetch.mock.calls[0]?.[1]?.headers).has('Authorization'),
    ).toBe(false);
  });

  test('a matching name and capability alone cannot receive a credential or transcript', async () => {
    const { call, fetch, imports } = fixture({
      handshake: {
        environmentId: 'receiver',
        capabilities: { conversationStationHandoff: true },
      },
    });
    expect((await call()).status).toBe(409);
    expect(imports()).toHaveLength(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
      new Headers(fetch.mock.calls[0]?.[1]?.headers).has('Authorization'),
    ).toBe(false);
  });

  test('refuses a paired Station that does not advertise the import, before sending history', async () => {
    const { call, imports } = fixture({ flags: {} });
    const response = await call();
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error?: string }).error).toBe(
      'Update the paired Station to continue chats there.',
    );
    expect(imports()).toHaveLength(0);
  });

  test('refuses another Agent and an unreadable conversation without contacting the paired Station', async () => {
    const other = fixture();
    expect(
      (
        await other.call({
          idempotencyKey: 'key-1',
          conversationId: 'conversation-one',
          targetAgent: 'someone-else',
        })
      ).status,
    ).toBe(400);
    expect(other.fetch).not.toHaveBeenCalled();
    const unreadable = fixture({ source: undefined });
    expect((await unreadable.call()).status).toBe(404);
    expect(unreadable.fetch).not.toHaveBeenCalled();
  });

  test('refuses a non-owner, and a Station that does not serve paired chats, before reading anything', async () => {
    const notOwner = fixture({ owner: false });
    expect((await notOwner.call()).status).toBe(403);
    expect(notOwner.readSource).not.toHaveBeenCalled();
    const off = fixture({ served: false });
    expect((await off.call()).status).toBe(404);
    expect(off.readSource).not.toHaveBeenCalled();
    expect(off.fetch).not.toHaveBeenCalled();
  });

  test("passes the receiver's own refusal on as definite", async () => {
    const { call } = fixture({
      importReply: () =>
        Response.json(
          { success: false, error: 'Target agent not found' },
          {
            status: 404,
            headers: {
              [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
            },
          },
        ),
    });
    const response = await call();
    expect(response.status).toBe(424);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      success: false,
      code: PEER_CONVERSATION_HANDOFF_REFUSAL_CODE,
      error: 'The paired Station refused this chat.',
    });
    // Its own text stays there.
    expect(JSON.stringify(body)).not.toContain('Target agent not found');
    expect(body.outcome).toBeUndefined();
  });

  test.each([
    {
      name: 'a gateway page',
      reply: () => new Response('<html>bad gateway</html>', { status: 502 }),
    },
    {
      name: 'a refusal without the Station envelope',
      reply: () => Response.json({ success: false }, { status: 409 }),
    },
    {
      name: 'a success without a conversation',
      reply: () =>
        Response.json(
          { success: true, data: {} },
          {
            headers: {
              [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
            },
          },
        ),
    },
  ])('reports $name after sending as an unknown outcome', async ({ reply }) => {
    const { call, imports } = fixture({ importReply: reply });
    const response = await call();
    expect(imports()).toHaveLength(1);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      success: false,
      outcome: 'indeterminate',
    });
  });

  test.each([
    {
      name: 'a scope refusal (403 insufficient_scope)',
      status: 403,
      body: { error: { code: 'insufficient_scope' } },
      code: PEER_CONVERSATION_HANDOFF_ACCESS_CODE,
    },
    {
      name: 'an origin refusal (403 origin_forbidden)',
      status: 403,
      body: { error: { code: 'origin_forbidden' } },
      code: PEER_CONVERSATION_HANDOFF_ACCESS_CODE,
    },
    {
      name: 'a body-size refusal (413 request_too_large)',
      status: 413,
      body: { error: { code: 'request_too_large', limit_bytes: 1048576 } },
      code: PEER_CONVERSATION_HANDOFF_REFUSAL_CODE,
    },
  ])(
    "takes the receiver middleware's $name as definite, so a retry is not offered forever",
    async ({ status, body: reply, code }) => {
      const { call } = fixture({
        importReply: () =>
          Response.json(reply, {
            status,
            headers: {
              [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
            },
          }),
      });
      const response = await call();
      expect(response.status).toBe(424);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        success: false,
        code,
      });
      expect(body.outcome).toBeUndefined();
    },
  );

  test('reports the counts the receiver saved, not the ones it read now', async () => {
    const { call } = fixture({
      importReply: () =>
        Response.json(
          {
            success: true,
            data: {
              conversationId: 'conversation:import:abc',
              carriedMessages: 5,
              omittedMessages: 900,
              nonTextMessages: 0,
              idempotent: true,
            },
          },
          {
            headers: {
              [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
            },
          },
        ),
    });
    expect(((await (await call()).json()) as { data: unknown }).data).toEqual({
      version: 1,
      environmentId: 'receiver',
      conversationId: 'conversation:import:abc',
      carriedMessages: 5,
      omittedMessages: 900,
      nonTextMessages: 0,
      idempotent: true,
    });
  });

  test("a failure reading this Station's own chat is said as such, before contacting the paired Station", async () => {
    const portable = Object.assign(
      new Error('This portable task cannot continue.'),
      { code: 'receiver_execution_not_offered' },
    );
    const { call, fetch } = fixture({ readSourceError: portable });
    const response = await call();
    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      success: false,
      error: "This chat can't be continued on another Station.",
      code: 'receiver_execution_not_offered',
    });
    expect(body.outcome).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  test('bounds the history by its encoded size, so escaped text still fits the receiver body ceiling', async () => {
    // 60 KB of a control character is 360 KB once JSON-escaped.
    const escaped = '\u0001'.repeat(60 * 1024);
    const { call, imports } = fixture({
      source: {
        agentSlug: 'helper',
        title: 'Escapes',
        messages: Array.from({ length: 8 }, (_, index) => ({
          id: `m${index}`,
          role: 'user' as const,
          parts: [{ type: 'text', text: escaped }],
        })),
      },
    });
    expect((await call()).status).toBe(200);
    const sent = String(imports()[0]![1]!.body);
    expect(Buffer.byteLength(sent, 'utf8')).toBeLessThanOrEqual(
      PEER_CONVERSATION_HANDOFF_MAX_REQUEST_BYTES,
    );
    expect(PEER_CONVERSATION_HANDOFF_MAX_REQUEST_BYTES).toBeLessThan(
      1024 * 1024,
    );
    const parsed = JSON.parse(sent) as ConversationImportRequestV1;
    expect(parsed.omittedMessages + parsed.messages.length).toBe(8);
    expect(parsed.shortenedMessages).toBe(parsed.messages.length);
  });

  test.each([
    {
      name: 'a credential the receiver will not let import (403 insufficient_scope)',
      status: 403,
      reply: { error: { code: 'insufficient_scope' } },
      code: PEER_CONVERSATION_HANDOFF_ACCESS_CODE,
    },
    {
      name: "a peer added with a person's device credential (403 paired_station_required)",
      status: 403,
      reply: {
        success: false,
        code: 'paired_station_required',
        error: 'Only a paired Station can continue a conversation here.',
      },
      code: PEER_CONVERSATION_HANDOFF_PAIRING_CODE,
    },
    {
      name: 'an ordinary refusal (404 Target agent not found)',
      status: 404,
      reply: { success: false, error: 'Target agent not found' },
      code: PEER_CONVERSATION_HANDOFF_REFUSAL_CODE,
    },
  ])('names why for $name', async ({ status, reply, code }) => {
    const { call } = fixture({
      importReply: () =>
        Response.json(reply, {
          status,
          headers: { [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE },
        }),
    });
    const response = await call();
    expect(response.status).toBe(424);
    expect(await response.json()).toMatchObject({ success: false, code });
  });

  test('a deleted import is named as such, not as a missing Agent', async () => {
    const { call } = fixture({
      importReply: () =>
        Response.json(
          {
            success: false,
            code: 'conversation_import_deleted',
            error: 'deleted',
          },
          {
            status: 409,
            headers: {
              [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
            },
          },
        ),
    });
    const response = await call();
    expect(response.status).toBe(424);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      success: false,
      code: 'conversation_import_deleted',
    });
    expect(body.outcome).toBeUndefined();
  });
});
