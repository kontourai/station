import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { describe, expect, test } from 'vitest';
import { groupMobileActivity } from '../components/chat-dock/mobile-activity-groups';
import type { ChatUIState } from '../contexts/active-chats-state';
import { sessionFailureText } from '../utils/sessionFailure';
import { partitionHomeWorkItems } from '../views/home/home-lane-model';
import { buildHomeWorkItems } from '../views/home/home-view-model';
import {
  partitionSessionLanes,
  sessionWorkStatus,
} from '../views/sessions/sessions-lane-model';

/**
 * #2310 — a session nothing has been sent to is a Draft, not live work.
 *
 * FIXTURE PROVENANCE, stated exactly (review L2): `SERVER_DRAFT` has the
 * field SHAPE the server builder (`buildOrchestrationSessionSummary`, lineage
 * consulted) emits for a never-prompted ACP session — the fields it sets and
 * the states it folds to, notably `status: 'ready'` and
 * `lifecycleState: 'queued'`, which is why the old fold called it "Ready" and
 * filed it under the old "Active now" lane. It is hand-transcribed, not a byte capture:
 * `eventCount` and the timestamps are illustrative. The server-side test
 * (`session-draft-lifecycle.test.ts`) is where the builder itself runs
 * against the recorded event sequence.
 */
const THREAD = 'grok-build:1790099828990';
const NOW = Date.parse('2026-09-22T20:00:00.000Z');

const SERVER_DRAFT: OrchestrationSessionSummary = {
  provider: 'acp',
  threadId: THREAD,
  status: 'ready',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  createdAt: '2026-09-22T17:58:14.194Z',
  updatedAt: '2026-09-22T17:58:15.194Z',
  isLoaded: false,
  isPersisted: true,
  eventCount: 3,
  lifecycleState: 'queued',
  pendingReview: false,
  assignedAgentSlug: agentId('grok-build'),
  projectSlug: 'example-project',
  conversationId: THREAD,
  environmentId: 'env-test',
  lastEventAt: '2026-09-22T17:58:14.534Z',
  lastEventMethod: 'policy.hooks-attached',
  effectiveModel: 'grok-4.7',
  effectiveModelOptions: {},
  requestedModel: 'grok-4.7',
  modelLaunchPlan: { kind: 'engine-selected', evidence: 'adapter-declared' },
  reportedModel: 'grok-4.7',
  hasActiveTurn: false,
  draft: true,
};

const SERVER_AFTER_FIRST_TURN: OrchestrationSessionSummary = {
  ...SERVER_DRAFT,
  lifecycleState: 'running',
  lastEventMethod: 'turn.started',
  hasActiveTurn: true,
  draft: false,
};

/**
 * A session with history and no open turn — the archive#1069 shape a restart
 * resume produces (`session.configured` re-attaches, `running`, no turn in
 * flight). The server says `draft: false`: it was begun, so it is filed by
 * its age and never as Not started.
 */
const SERVER_READY_WITH_HISTORY: OrchestrationSessionSummary = {
  ...SERVER_DRAFT,
  threadId: 'claude:1790000000000',
  conversationId: 'claude:1790000000000',
  provider: 'claude',
  lifecycleState: 'running',
  lastEventMethod: 'session.configured',
  hasActiveTurn: false,
  draft: false,
};

function inboxGroups(
  sessions: OrchestrationSessionSummary[],
  chats: Record<string, Partial<ChatUIState>> = {},
) {
  const items = buildHomeWorkItems({
    chats: chats as Record<string, ChatUIState>,
    sessions,
    agents: [],
  });
  const groups = groupMobileActivity(items, NOW, {});
  const idsIn = (id: string) =>
    groups.find((group) => group.id === id)?.items.map((item) => item.id) ?? [];
  /** Every live group (Needs you / Running / Not started) — "is it live at all". */
  const liveIds = () => [
    ...idsIn('needsYou'),
    ...idsIn('running'),
    ...idsIn('idle'),
  ];
  return { items, groups, idsIn, liveIds };
}

describe('Draft sessions are not live work (#2310)', () => {
  test('the recorded never-prompted session is a Draft under Not started, without claiming it is working', () => {
    const { items, idsIn } = inboxGroups([SERVER_DRAFT]);
    expect(items[0]?.lifecycleLabel).toBe('Draft');
    expect(idsIn('running')).toEqual([]);
    expect(idsIn('needsYou')).toEqual([]);
    expect(idsIn('idle')).toEqual([THREAD]);
    expect(idsIn('drafts')).toEqual([]);
    expect(sessionWorkStatus(SERVER_DRAFT, [], NOW).word).toBe('Draft');
  });

  test('a session with history and no open turn rests under Earlier', () => {
    const { idsIn, liveIds } = inboxGroups([SERVER_READY_WITH_HISTORY]);
    expect(liveIds()).toEqual([]);
    expect(idsIn('earlier')).toEqual([SERVER_READY_WITH_HISTORY.threadId]);
    expect(idsIn('drafts')).toEqual([]);
    expect(sessionWorkStatus(SERVER_READY_WITH_HISTORY, [], NOW).word).toBe(
      'Idle',
    );
  });

  test('the first turn promotes the same row into Running', () => {
    const { items, idsIn } = inboxGroups([SERVER_AFTER_FIRST_TURN]);
    expect(items[0]?.lifecycleLabel).toBe('Running');
    expect(idsIn('running')).toEqual([THREAD]);
    expect(idsIn('drafts')).toEqual([]);
  });

  test('an absent draft field is not a Draft claim', () => {
    const { draft: _draft, ...undecided } = SERVER_DRAFT;
    const { items, idsIn } = inboxGroups([undecided]);
    expect(items[0]?.lifecycleLabel).toBe('Ready');
    expect(idsIn('idle')).toEqual([]);
    expect(idsIn('earlier')).toEqual([THREAD]);
  });

  test('a Draft that failed or is waiting on the user keeps the more specific state', () => {
    const failed = { ...SERVER_DRAFT, lifecycleState: 'failed' as const };
    const waiting = {
      ...SERVER_DRAFT,
      threadId: 'grok-build:2',
      conversationId: 'grok-build:2',
      lifecycleState: 'needs_input' as const,
    };
    const { items } = inboxGroups([failed, waiting]);
    expect(
      Object.fromEntries(items.map((item) => [item.id, item.lifecycleLabel])),
    ).toEqual({ [THREAD]: 'Failed', 'grok-build:2': 'Needs attention' });
  });

  describe('a turn the user has already submitted never hides as a Draft', () => {
    // The open chat's store key IS the thread id for an eagerly created
    // session (`${agentSlug}:${Date.now()}`), so the chat row and the
    // server row fold into one conversation row.
    test('optimistic send (status sending) reads Running, in Running', () => {
      const { items, idsIn } = inboxGroups([SERVER_DRAFT], {
        [THREAD]: {
          agentSlug: 'grok-build',
          status: 'sending',
          orchestrationStatus: 'running',
          createdAt: Date.parse('2026-09-22T17:58:14.000Z'),
          messages: [],
        },
      });
      expect(items).toHaveLength(1);
      expect(items[0]?.lifecycleLabel).toBe('Running');
      expect(idsIn('running')).toEqual([THREAD]);
    });

    test('an offline-queued first message reads Needs attention, in Needs you', () => {
      const { items, idsIn } = inboxGroups([SERVER_DRAFT], {
        [THREAD]: {
          agentSlug: 'grok-build',
          status: 'queued',
          orchestrationStatus: 'running',
          createdAt: Date.parse('2026-09-22T17:58:14.000Z'),
          messages: [],
        },
      });
      expect(items[0]?.lifecycleLabel).toBe('Needs attention');
      expect(idsIn('needsYou')).toEqual([THREAD]);
    });

    test('an idle open chat on a Draft session defers to the server: Draft', () => {
      const { items, idsIn } = inboxGroups([SERVER_DRAFT], {
        [THREAD]: {
          agentSlug: 'grok-build',
          status: 'idle',
          orchestrationStatus: 'running',
          createdAt: Date.parse('2026-09-22T17:58:14.000Z'),
          messages: [],
        },
      });
      expect(items[0]?.lifecycleLabel).toBe('Draft');
      expect(idsIn('idle')).toEqual([THREAD]);
      expect(idsIn('drafts')).toEqual([]);
    });
  });

  // #2310 review H1: the sending device. Opening a Draft marks the chat
  // started, so the first send used to leave the session list cache alone;
  // once the turn finished the chat read 'Recent' (not locally actionable)
  // and the stale server Draft won the merge — real work filed as a Draft.
  // Driven through the real merge, one state per step, with the server
  // summary deliberately NOT refreshed at any step.
  test('open a Draft, send, turn completes: the row never falls back into Drafts', () => {
    const chatKey = 'grok-build:1790100000000';
    const opened: Partial<ChatUIState> = {
      agentSlug: 'grok-build',
      conversationId: THREAD,
      currentSessionId: THREAD,
      orchestrationSessionStarted: true,
      status: 'idle',
      createdAt: Date.parse('2026-09-22T19:00:00.000Z'),
      messages: [],
    };
    const userMessage = {
      role: 'user',
      content: 'first prompt',
      timestamp: Date.parse('2026-09-22T19:00:05.000Z'),
    };
    const sending: Partial<ChatUIState> = {
      ...opened,
      status: 'sending',
      orchestrationStatus: 'running',
      messages: [userMessage] as ChatUIState['messages'],
    };
    const completed: Partial<ChatUIState> = {
      ...opened,
      status: 'idle',
      orchestrationStatus: 'running',
      messages: [
        userMessage,
        {
          role: 'assistant',
          content: 'done',
          timestamp: Date.parse('2026-09-22T19:00:09.000Z'),
        },
      ] as ChatUIState['messages'],
    };
    const step = (chat: Partial<ChatUIState>) => {
      const { items, idsIn } = inboxGroups([SERVER_DRAFT], {
        [chatKey]: chat,
      });
      expect(items).toHaveLength(1);
      return { label: items[0]?.lifecycleLabel, drafts: idsIn('drafts') };
    };

    expect(step(opened)).toEqual({ label: 'Draft', drafts: [] });
    expect(step(sending)).toEqual({ label: 'Running', drafts: [] });
    const after = step(completed);
    expect(after.drafts).toEqual([]);
    expect(after.label).not.toBe('Draft');
  });

  // Review M1/F1/F2: the recorded grok thread's sends did not take and no
  // activity followed. The server keeps the event fold (`queued`) and says so
  // through the attribution and `blockedReason`; every client surface reads
  // that as Failed, with the reason, out of the live lanes.
  describe.each([
    {
      kind: 'send_refused' as const,
      detail: 'Station refused the send before it started.',
    },
    {
      kind: 'send_failed' as const,
      detail: 'The send failed and no activity has been recorded since.',
    },
  ])('a first send that did not take ($kind)', ({ kind, detail }) => {
    const sendFailure: OrchestrationSessionSummary = {
      ...SERVER_DRAFT,
      draft: false,
      blockedReason: detail,
      terminalAttribution: { kind, detail },
    };

    test('is Failed with its reason, not a Draft and not live', () => {
      const { items, idsIn, liveIds } = inboxGroups([sendFailure]);
      expect(items[0]?.lifecycleLabel).toBe('Failed');
      expect(items[0]?.failureNotice).toBe(detail);
      expect(liveIds()).toEqual([]);
      expect(idsIn('drafts')).toEqual([]);
      // A terminal lane: "Just finished" while it lingers, "Earlier" after
      // (this fixture is two hours old, so Earlier).
      expect([...idsIn('settled'), ...idsIn('earlier')]).toEqual([THREAD]);
    });

    test('the dock banner and session detail say why (sessionFailureText)', () => {
      expect(sessionFailureText(sendFailure)).toBe(detail);
    });
  });

  test('Home and the Sessions list file the Draft the same way', () => {
    const items = buildHomeWorkItems({
      chats: {},
      sessions: [SERVER_DRAFT, SERVER_READY_WITH_HISTORY],
      agents: [],
    });
    const partition = partitionHomeWorkItems({
      items,
      now: NOW,
      snoozedUntil: new Map(),
    });
    expect(partition.idle.map((item) => item.id)).toEqual([
      SERVER_READY_WITH_HISTORY.threadId,
    ]);
    expect(partition.drafts?.map((item) => item.id)).toEqual([THREAD]);

    const lanes = partitionSessionLanes({
      sessions: [SERVER_DRAFT, SERVER_READY_WITH_HISTORY],
      agents: [],
      now: NOW,
    });
    expect(
      Object.fromEntries(
        lanes.map((lane) => [
          lane.id,
          lane.sessions.map((session) => session.threadId),
        ]),
      ),
    ).toEqual({
      idle: [SERVER_READY_WITH_HISTORY.threadId],
      drafts: [THREAD],
    });
  });
});
