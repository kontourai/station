import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { ProviderSessionStartInput } from '../../../providers/adapter-shape.js';
import { createChildDelegationContext } from '../../../runtime/agents/delegation.js';
import { observeDelegatedTask } from '../../../tools/station-control-delegation.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

/**
 * A delegated chat names the chat that started it, through the real service
 * and store, at every read that describes the chat.
 */
const makeTempDir = trackTempDirs();
const LEAD = 'harbor-lead';
const CHILD = 'harbor-check';
const TITLE = 'Plan the harbor release';
const OWNER = 'human:owner';
const HERE = 'environment-here';
const as = (userId: string) =>
  sessionReadAuthorityFromRequest(userId, undefined, undefined);

class RecordingAdapter extends GateTestAdapter {
  override async startSession(input: ProviderSessionStartInput) {
    const session = await super.startSession(input);
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: new Date().toISOString(),
      method: 'session.started',
      sessionId: input.threadId,
      metadata: input.metadata,
    } as CanonicalRuntimeEvent);
    return session;
  }
}

const open: Array<() => Promise<void>> = [];
beforeEach(() => {
  vi.stubEnv('STATION_API_BASE', 'http://asking-chat.test');
  vi.stubGlobal('fetch', async () => Response.json({ environmentId: HERE }));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const close of open.splice(0)) await close();
});

/** The owner's lead chat, and the chat it started, owned by `childOwner`. */
async function station(
  options: {
    childOwner?: string;
    parentTaskId?: string;
    attested?: boolean;
  } = {},
) {
  const store = new EventStore(join(makeTempDir('asking-chat-'), 'o.sqlite'));
  const adapter = new RecordingAdapter();
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  open.push(async () => {
    await service.shutdown();
    adapter.events.close();
    store.close();
  });
  const start = async (
    threadId: string,
    metadata: Record<string, unknown>,
    internal?: Parameters<OrchestrationService['dispatch']>[2],
  ) => {
    await service.dispatch(
      {
        type: 'startSession',
        input: { threadId, provider: 'claude', metadata },
      },
      { userId: String(metadata.userId) },
      internal,
    );
    await vi.waitFor(() =>
      expect(
        store.firstEventByMethod(threadId, 'session.started'),
      ).toBeDefined(),
    );
  };
  await start(LEAD, { userId: OWNER });
  store.setConversationName(LEAD, TITLE);
  const context = createChildDelegationContext({
    agentSlug: 'planner',
    conversationId: LEAD,
    sessionId: LEAD,
  });
  await start(
    CHILD,
    {
      userId: options.childOwner ?? OWNER,
      taskId: CHILD,
      parentTaskId: options.parentTaskId ?? LEAD,
      targetKind: 'agent',
      targetId: 'planner',
      delegation: context,
    },
    {
      conversationIdentity: { conversationId: CHILD, environmentId: HERE },
      ...(options.attested === false
        ? {}
        : {
            delegationProvenance: { context, provenance: 'caller-derived' },
          }),
    },
  );

  /** Every read of the child this reader has, by name. */
  const reads = async (userId: string) => {
    const authority = as(userId);
    const [all, one, detail, page, window] = await Promise.all([
      service.listSessionReadModel(authority, { purpose: 'session-list' }),
      service.listSessionReadModel(authority, {
        purpose: 'session-list',
        threadIds: [CHILD],
      }),
      service.readSession(CHILD, authority),
      service.readSessionEventPage(CHILD, {
        afterSequence: 0,
        limit: 50,
        authority,
      }),
      service.readSessionEventWindow(CHILD, { turnLimit: 5, authority }),
    ]);
    return {
      all: all.find((row) => row.threadId === CHILD),
      one: one[0],
      detail: detail?.session,
      page: page?.session,
      window: window?.session,
    };
  };
  const started = (userId: string) =>
    service.eventForReader(
      store.firstEventByMethod(CHILD, 'session.started')!.payload,
      as(userId),
    );
  /** What a tool or the CLI is told about the delegated task. */
  const status = (userId: string) =>
    observeDelegatedTask({ taskId: CHILD, userId }, service);
  return { reads, service, started, status, store };
}

describe('the chat that started a delegated chat', () => {
  test('is named, with its current title, at every read', async () => {
    const { reads, store } = await station();
    for (const [read, session] of Object.entries(await reads(OWNER))) {
      expect(session?.inputOrigin?.askingChat, read).toEqual({
        conversationId: LEAD,
        title: TITLE,
      });
      expect(session?.delegation?.parentTaskId, read).toBe(LEAD);
    }
    store.setConversationName(LEAD, 'Harbor release, second try');
    for (const [read, session] of Object.entries(await reads(OWNER)))
      expect(session?.inputOrigin?.askingChat?.title, read).toBe(
        'Harbor release, second try',
      );
  });

  test('is left out whole for a reader of the delegated chat only', async () => {
    const { reads, started } = await station({ childOwner: 'human:helper' });
    for (const [read, session] of Object.entries(await reads('human:helper'))) {
      // The control: this reader does have the delegated chat.
      expect(session?.inputOrigin?.taskId, read).toBe(CHILD);
      expect(JSON.stringify(session), read).not.toContain(LEAD);
      expect(JSON.stringify(session), read).not.toContain(TITLE);
    }
    const event = JSON.stringify(started('human:helper'));
    expect(event).toContain(CHILD);
    expect(event).not.toContain(LEAD);
  });

  test('the task status names it only for a reader of both', async () => {
    const both = await station();
    expect(await both.status(OWNER)).toMatchObject({
      taskId: CHILD,
      parentTaskId: LEAD,
    });
    const { status } = await station({ childOwner: 'human:helper' });
    const seen = await status('human:helper');
    expect(seen.taskId).toBe(CHILD);
    expect(JSON.stringify(seen)).not.toContain(LEAD);
  });

  test('stays on the recorded start for a reader of both', async () => {
    const { started, store } = await station();
    expect(started(OWNER)).toEqual(
      store.firstEventByMethod(CHILD, 'session.started')!.payload,
    );
  });

  test("is not taken from a requester's own word", async () => {
    const { reads } = await station({ attested: false });
    for (const [read, session] of Object.entries(await reads(OWNER))) {
      expect(session?.inputOrigin?.taskId, read).toBe(CHILD);
      expect(session?.inputOrigin?.askingChat, read).toBeUndefined();
    }
  });

  test('a parent that names no chat of this Station is kept', async () => {
    const { reads } = await station({
      childOwner: 'human:helper',
      parentTaskId: 'release-notes',
    });
    for (const [read, session] of Object.entries(await reads('human:helper')))
      expect(session?.delegation?.parentTaskId, read).toBe('release-notes');
  });
});
