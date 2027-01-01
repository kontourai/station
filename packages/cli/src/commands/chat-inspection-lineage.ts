import { createHash } from 'node:crypto';
import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import {
  DelegationApiError,
  listDelegatedTasks,
} from '@kontourai/station-sdk/client';
import { chatSummary, lookupChat } from './chat-inspection-summary.js';
import type { ChatRequestOptions } from './chat-mcp-tools.js';

/** The local task inventory is bounded. A truncated page cannot prove a root. */
export async function chatRelations(base: string, opts: ChatRequestOptions) {
  const parentByChat = new Map<string, string>();
  try {
    const { tasks, truncated } = await listDelegatedTasks(
      base,
      { limit: 100 },
      opts,
    );
    for (const task of tasks) {
      if (task.parentTaskId && task.environment.kind === 'current')
        parentByChat.set(task.conversationId, task.parentTaskId);
    }
    return { parentByChat, truncated };
  } catch (error) {
    if (
      error instanceof DelegationApiError &&
      (error.status === 403 || error.status === 404 || error.status === 503)
    )
      return { parentByChat, truncated: true };
    throw error;
  }
}

interface Edge {
  parentChatId: string;
  childChatId: string;
  relationship: 'fork' | 'subagent';
  branchPointTurnId?: string;
}

function links(row: ConversationListItem, parents: Map<string, string>) {
  const parent = parents.get(row.id);
  const from = row.forkProvenance?.forkedFrom;
  const up: Edge[] = [];
  const down: Edge[] = [];
  if (from && from.targetConversationId === row.id)
    up.push({
      parentChatId: from.sourceConversationId,
      childChatId: row.id,
      relationship: 'fork',
      branchPointTurnId: from.branchPointTurnId,
    });
  if (parent)
    up.push({
      parentChatId: parent,
      childChatId: row.id,
      relationship: 'subagent',
    });
  for (const fork of row.forkProvenance?.forkedTo ?? []) {
    if (fork.sourceConversationId === row.id)
      down.push({
        parentChatId: row.id,
        childChatId: fork.targetConversationId,
        relationship: 'fork',
        branchPointTurnId: fork.branchPointTurnId,
      });
  }
  for (const [childChatId, parentChatId] of parents) {
    if (parentChatId === row.id)
      down.push({ parentChatId, childChatId, relationship: 'subagent' });
  }
  return { up, down };
}

interface LineageQuery {
  direction: 'ancestors' | 'descendants' | 'both';
  depth: number;
  limit: number;
  cursor?: string;
}

// Revalidate earlier pages under the current caller before continuing. A cursor
// is a position in the visible graph and never supplies ids or read authority.
export async function lineagePage(
  base: string,
  focus: ConversationListItem,
  query: LineageQuery,
  opts: ChatRequestOptions,
) {
  const { parentByChat, truncated } = await chatRelations(base, opts);
  const seen = new Set([focus.id]);
  const queue: {
    edge: Edge;
    distance: number;
    ancestor: boolean;
    id: string;
  }[] = [];
  let incomplete = truncated;
  let rootChatId: string | undefined;
  function visit(row: ConversationListItem, distance: number) {
    const { up, down } = links(row, parentByChat);
    if (
      query.direction !== 'descendants' &&
      distance <= 0 &&
      !up.length &&
      !truncated
    )
      rootChatId = row.id;
    if (Math.abs(distance) >= query.depth) return;
    if (query.direction !== 'descendants' && distance <= 0)
      for (const edge of up)
        queue.push({
          edge,
          distance: distance - 1,
          ancestor: true,
          id: edge.parentChatId,
        });
    if (query.direction !== 'ancestors' && distance >= 0)
      for (const edge of down)
        queue.push({
          edge,
          distance: distance + 1,
          ancestor: false,
          id: edge.childChatId,
        });
  }
  visit(focus, 0);
  const nodes = [];
  const edges: Edge[] = [];
  const offset = query.cursor ? Number(query.cursor.split('.')[0]) : 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100)
    throw new Error('Invalid lineage cursor.');
  // Keep recursive reads bounded even on cyclic or very wide graphs.
  for (const step of queue) {
    if (seen.has(step.id)) continue;
    if (seen.size > 100) {
      incomplete = true;
      break;
    }
    seen.add(step.id);
    const row = await lookupChat(base, step.id, opts);
    if (!row) continue;
    nodes.push({
      ...chatSummary(row),
      distance: Math.abs(step.distance),
      direction: step.ancestor ? 'ancestor' : 'descendant',
    });
    edges.push(step.edge);
    if (nodes.length > offset + query.limit) break;
    visit(row, step.distance);
  }
  function cursorAt(count: number) {
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          base,
          focus.id,
          query.direction,
          query.depth,
          edges.slice(0, count),
        ]),
      )
      .digest('base64url');
    return `${count}.${fingerprint}`;
  }
  if (
    query.cursor &&
    (offset > nodes.length || query.cursor !== cursorAt(offset))
  )
    throw new Error('Lineage changed or cursor is invalid. Restart the query.');
  const end = offset + query.limit;
  return {
    chat: chatSummary(focus),
    rootChatId,
    nodes: nodes.slice(offset, end),
    edges: edges.slice(offset, end),
    coverage: incomplete ? 'partial' : 'complete',
    nextCursor: nodes.length > end ? cursorAt(end) : null,
  };
}
