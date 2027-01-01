import type {
  ConversationReadPage,
  OrchestrationConversationEventWindow,
} from '@kontourai/station-contracts/orchestration';
import {
  getOrchestrationConversationEventWindow,
  getSessionDigest,
  readConversation,
  resolveChatOpen,
  SessionReadsUnsupportedError,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  activityItem,
  latestActivity,
  supportsSteering,
} from './chat-inspection-activity.js';
import {
  chatPoint,
  chatSummary,
  type InspectedChat,
  lookupChat,
} from './chat-inspection-summary.js';
import {
  type ChatRequestOptions,
  cursor,
  id,
  limit,
} from './chat-mcp-tools.js';
import type { ConversationTarget } from './conversation-mcp-targets.js';

export const viewInput = {
  chatId: id,
  view: z
    .enum(['summary', 'messages', 'activity', 'runs', 'sessions'])
    .default('messages'),
  cursor,
  limit: limit.describe(
    'Messages per page, or turns per activity/runs page (max 20 turns).',
  ),
  aroundMessageId: id.optional(),
  from: z.enum(['start', 'end']).optional(),
  maxCharsPerItem: z.number().int().min(1).max(16384).optional(),
};
type ViewQuery = z.output<z.ZodObject<typeof viewInput>>;

export async function chatDigest(
  base: string,
  chatId: string,
  query: { turnLimit?: number; cursor?: string },
  opts: ChatRequestOptions,
) {
  // Station resolves the current execution and folds turns across the chat's
  // entire session lineage. The server cursor is already bound to that chat.
  const result = await getSessionDigest(base, chatId, query, opts);
  if (result.session.conversationId !== chatId)
    throw new Error('Unexpected chat digest.');
  return { chatId, ...result };
}

export async function messagePage(
  base: string,
  query: {
    chatId: string;
    limit?: number;
    cursor?: string;
    aroundMessageId?: string;
    from?: 'start' | 'end';
  },
  opts: ChatRequestOptions,
) {
  const { chatId, cursor, limit, aroundMessageId, from } = query;
  const page = await readConversation(
    base,
    chatId,
    {
      cursor,
      limit,
      aroundMessageId,
      from: from ?? (cursor || aroundMessageId ? undefined : 'end'),
    },
    opts,
  );
  if (page.conversationId !== chatId)
    throw new Error('Unexpected conversation.');
  return page;
}

export function executionHistory(page: ConversationReadPage) {
  const p = page.provenance;
  if (p?.status !== 'available') return { status: 'unavailable' as const };
  return {
    status: p.status,
    currentSessionId: p.currentSessionId,
    sessions: p.sessions.map(
      ({ sessionId, provider, agentSlug, agentDisplayName }) => ({
        sessionId,
        provider,
        agentSlug,
        agentDisplayName,
      }),
    ),
    handoffs: p.handoffs.map(
      ({
        predecessorSessionId,
        sessionId,
        targetAgentId,
        targetProvider,
        targetModelId,
        createdAt,
        carried,
        reset,
        nativeReturn,
      }) => ({
        predecessorSessionId,
        sessionId,
        targetAgentId,
        targetProvider,
        targetModelId,
        createdAt,
        carried,
        reset,
        nativeReturn,
      }),
    ),
  };
}

async function runtimePage(
  base: string,
  q: ViewQuery,
  opts: ChatRequestOptions,
) {
  const activity = q.view === 'activity';
  const w =
    await getOrchestrationConversationEventWindow<OrchestrationConversationEventWindow>(
      base,
      q.chatId,
      {
        turnLimit: activity ? (q.limit ?? 5) : 1,
        cursor: activity ? q.cursor : undefined,
      },
      opts,
    );
  if (
    w.conversationId !== q.chatId ||
    !w.currentSessionId ||
    !w.session?.threadId
  )
    throw new Error('Unexpected chat event window.');
  return w;
}

// Attached sessions can have a transcript without an assigned Station agent.
// A missing chat detail never grants access. Only the exact authorized,
// read-only event window can describe such a session for inspection.
async function attachedWindow(
  base: string,
  q: ViewQuery,
  opts: ChatRequestOptions,
) {
  if (!q.chatId.startsWith('external:')) return;
  const window = await runtimePage(base, q, opts);
  if (
    window.currentSessionId === q.chatId &&
    window.session.threadId === q.chatId &&
    window.session.controlMode === 'read-only-attached'
  )
    return window;
}

export async function currentSessionId(
  base: string,
  chatId: string,
  opts: ChatRequestOptions,
  purpose: 'wait' | 'configure',
) {
  const chat = await resolveChatOpen(base, chatId, opts);
  if (chat === null && purpose === 'wait') {
    const attached = await attachedWindow(
      base,
      { chatId, view: 'summary' },
      opts,
    );
    if (attached) return attached.currentSessionId;
  }
  if (chat?.status !== 'resolved')
    throw new ProtocolError(-32602, 'The chat has no current execution.');
  return id.parse(chat.currentSessionId);
}

export async function inspectionTarget(
  base: string,
  q: ViewQuery,
  opts: ChatRequestOptions,
  includeWorkspace: boolean,
): Promise<{
  row: InspectedChat;
  attached?: OrchestrationConversationEventWindow;
}> {
  const row = await chatPoint(base, q.chatId, opts, includeWorkspace);
  if (row && row !== 'missing') return { row };
  if (row === 'missing') {
    const attached = await attachedWindow(base, q, opts);
    if (attached) {
      const { session } = attached;
      return {
        attached,
        row: {
          id: q.chatId,
          source: 'runtime',
          title: session.displayTitle,
          agentSlug: session.assignedAgentSlug,
          projectSlug: session.projectSlug,
          provider: session.provider,
          lifecycleState: session.lifecycleState,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          model: session.reportedModel ?? session.model,
          hasActiveTurn: session.hasActiveTurn,
          activity: session.conversationActivity,
        },
      };
    }
  }
  throw new ProtocolError(-32602, 'Choose a visible chat.');
}

function messageItems(page: ConversationReadPage, maxChars?: number) {
  return page.messages.map((message) => {
    if (!maxChars) return message;
    const chars = Array.from(message.text);
    if (chars.length <= maxChars) return message;
    return {
      ...message,
      text: chars.slice(0, maxChars).join(''),
      textTruncated: message.textTruncated ?? {
        originalBytes: Buffer.byteLength(message.text),
      },
    };
  });
}

async function recentRuns(
  base: string,
  q: ViewQuery,
  opts: ChatRequestOptions,
) {
  const runs = q.view === 'runs';
  try {
    return await chatDigest(
      base,
      q.chatId,
      { turnLimit: runs ? q.limit : 3, cursor: runs ? q.cursor : undefined },
      opts,
    );
  } catch (error) {
    // Older hosts and externally attached work may not offer digests.
    if (
      !runs &&
      (error instanceof SessionReadsUnsupportedError ||
        (error instanceof StationHttpError &&
          [403, 404].includes(error.status)))
    )
      return undefined;
    throw error;
  }
}

export async function chatView(
  base: string,
  access: ConversationTarget['access'],
  q: ViewQuery,
  opts: ChatRequestOptions,
) {
  const messages = q.view === 'messages';
  const turns = q.view === 'runs' || q.view === 'activity';
  if (
    (turns && q.limit && q.limit > 20) ||
    (!messages && (q.aroundMessageId || q.from || q.maxCharsPerItem)) ||
    (!turns && !messages && (q.cursor || q.limit)) ||
    [q.cursor, q.aroundMessageId, q.from].filter(Boolean).length > 1
  )
    throw new ProtocolError(
      -32602,
      'Use message positioning only for messages. Activity and runs page by up to 20 turns. Summary and sessions take no pagination.',
    );
  const { row, attached } = await inspectionTarget(base, q, opts, true);
  const runtime = row.source === 'runtime';
  if (!runtime && turns)
    throw new ProtocolError(
      -32602,
      'Saved chats without execution history support summary, messages and sessions.',
    );
  const [page, window, digest, admission] = await Promise.all([
    messagePage(base, messages ? q : { chatId: q.chatId, limit: 1 }, opts),
    attached ?? (runtime ? runtimePage(base, q, opts) : undefined),
    runtime ? recentRuns(base, q, opts) : undefined,
    !attached && access === 'control'
      ? resolveChatOpen(base, q.chatId, opts)
      : undefined,
  ]);
  const history = executionHistory(page);
  // A reserved successor can have a current id before its engine starts.
  // The history window then contains its predecessor's summary.
  const session =
    window?.session.threadId === window?.currentSessionId
      ? window?.session
      : undefined;
  // An intervening handoff invalidates the earlier observation. Never combine
  // a prior Session's turn id with a successor's permission or identity.
  const resolved = admission?.status === 'resolved' ? admission : undefined;
  const sessionId =
    resolved?.currentSessionId ??
    window?.currentSessionId ??
    history.currentSessionId;
  const activity = latestActivity(row, window?.session, admission ?? undefined);
  const current = [
    history.currentSessionId,
    window?.currentSessionId,
    window?.session.threadId,
    activity?.currentThreadId,
    activity?.openTurn?.threadId,
  ].every((value) => !value || value === sessionId);
  const turn =
    current && activity?.openTurn?.threadId === sessionId
      ? activity?.openTurn
      : undefined;
  const control =
    access === 'control' &&
    current &&
    admission?.callerAccess?.continue === true;
  const canGuide =
    control &&
    resolved !== undefined &&
    session?.controlMode === 'station-owned' &&
    !!turn;
  const tree =
    session?.workspaceIsolation?.mode === 'worktree'
      ? session.workspaceIsolation
      : undefined;
  const fork = row.forkProvenance?.forkedFrom;
  const parentId =
    fork?.sourceConversationId ?? session?.delegation?.parentTaskId;
  const parent = parentId ? await lookupChat(base, parentId, opts) : null;
  const summary = chatSummary(row, page);
  return {
    chat: {
      ...summary,
      activeTurnId: turn?.turnId,
      hasActiveTurn: current
        ? activity
          ? Boolean(turn)
          : row.hasActiveTurn
        : undefined,
      turnCount: digest?.session.turnCount,
      status: session?.lifecycleState ?? summary.status,
      engine: session?.provider ?? summary.engine,
      model: session?.reportedModel ?? session?.appliedModel ?? summary.model,
      lastTurnSource: session?.turnOrigin?.latest.reported.surface,
      pendingRequestCount: session?.openRequestIds?.length,
      failureCode: session?.failureCode,
    },
    view: q.view,
    notice: page.notice,
    workspace: {
      workingDirectory: session?.cwd,
      worktreePath: tree?.path,
      branch: tree?.branch ?? summary.branch,
      pullRequests: summary.pullRequests,
    },
    lineage: parent
      ? {
          parentChatId: parent.id,
          relationshipToParent: fork ? 'fork' : 'subagent',
          branchPointTurnId: fork?.branchPointTurnId,
        }
      : {},
    execution: {
      currentSessionId: sessionId,
      ...(current ? {} : { sessionChanged: true }),
      sessionCount: history.sessions?.length,
      handoffCount: history.handoffs?.length,
      controlMode: session?.controlMode,
      mode: session?.currentModeId,
      approvalMode: session?.appliedApprovalMode,
    },
    capabilities: {
      access: attached ? 'read-only' : access,
      canRename: access === 'control' && row.canRename === true,
      canSend: control && !turn && admission?.canContinue === true,
      canSteer:
        canGuide &&
        turn?.trigger !== 'provider' &&
        supportsSteering(
          resolved?.execution?.durability ?? session?.durability,
        ),
      canInterrupt: canGuide,
    },
    recentRuns:
      q.view === 'runs'
        ? undefined
        : digest?.turns.map(({ turnId, startedAt, outcome }) => ({
            turnId,
            startedAt,
            outcome,
          })),
    items: messages
      ? messageItems(page, q.maxCharsPerItem)
      : q.view === 'activity'
        ? window?.events.map(activityItem)
        : q.view === 'runs'
          ? digest?.turns
          : q.view === 'sessions'
            ? history.sessions
            : [],
    ...(q.view === 'sessions' ? { history } : {}),
    ...(q.view === 'activity'
      ? {
          watermark: window?.watermark,
          turnStartDetached: window?.turnStartDetached,
        }
      : {}),
    pagination: {
      prevCursor: messages ? page.prevCursor : null,
      nextCursor: messages
        ? page.nextCursor
        : q.view === 'activity'
          ? (window?.nextCursor ?? null)
          : q.view === 'runs'
            ? (digest?.nextCursor ?? null)
            : null,
    },
  };
}
