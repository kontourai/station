import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import { createContext, useContext } from 'react';
import type { RunBlock, ToolCallLike } from './tool-call-runs';
import type { TranscriptRow } from './transcriptProjection';

/** Loaded transcript children retain their spawn anchors and all settled results.
 * Each child uses the contract fold independently: live-registry retention must
 * not evict a historical card whose spawn is still in the loaded window.
 */
export interface TranscriptChild {
  item: ChildWorkItem;
  spawn?: {
    turnId: string;
    eventIndex: number;
    standalone: boolean;
    toolAnchor: boolean;
    messageId?: string;
    textOffset: number;
    turnTextOffset: number;
    afterToolCallId?: string;
  };
  toolAnchor: boolean;
  /** The engine of the session that reported the child (its event envelope). */
  provider?: string;
  stationName?: string;
}

export type TranscriptChildren = ReadonlyMap<string, TranscriptChild>;

export type ChildTranscriptRow =
  | TranscriptRow
  | {
      readonly id: string;
      readonly kind: 'subagent';
      readonly child: TranscriptChild;
    };

export const TranscriptChildrenContext = createContext<TranscriptChildren>(
  new Map(),
);

export const TranscriptTurnContext = createContext<
  | {
      threadId?: string;
      turnId?: string;
      messageId?: string;
      firstRow?: boolean;
      wholeTurn?: boolean;
      browserOwner?: string;
    }
  | undefined
>(undefined);

export function useTranscriptChildrenForCalls(
  toolCallIds: readonly string[],
): TranscriptChild[] {
  const children = useContext(TranscriptChildrenContext);
  const turn = useContext(TranscriptTurnContext);
  return [...new Set(toolCallIds)].flatMap((toolCallId) =>
    [...children.values()].filter(
      (child) =>
        (child.toolAnchor || !child.spawn?.standalone) &&
        child.item.parent?.toolCallId === toolCallId &&
        (!turn?.threadId || child.item.reporterThreadId === turn.threadId),
    ),
  );
}

type ChildBlock = { type: 'subagent'; key: string; child: TranscriptChild };

/** UI-only blocks; never add display markers to canonical events or messages. */
export function useTranscriptChildBlocks<P extends ToolCallLike>(
  blocks: RunBlock<P>[],
): (RunBlock<P> | ChildBlock)[] {
  const children = useContext(TranscriptChildrenContext);
  const turn = useContext(TranscriptTurnContext);
  const renderedCalls = new Set(
    blocks.flatMap((block) =>
      block.type === 'tool-call-run'
        ? block.calls
            .map((call) => call.part.toolCallId)
            .filter((id) => id !== undefined)
        : [],
    ),
  );
  const pending = [...children.entries()].filter(
    ([, child]) =>
      !child.toolAnchor &&
      !child.spawn?.standalone &&
      (!child.item.parent?.toolCallId ||
        !renderedCalls.has(child.item.parent.toolCallId)) &&
      child.spawn &&
      child.spawn.turnId === turn?.turnId &&
      (turn?.wholeTurn ||
        (child.spawn.messageId
          ? child.spawn.messageId === turn?.messageId
          : turn?.firstRow !== false)) &&
      child.item.reporterThreadId === turn?.threadId,
  );
  if (!pending.length) return blocks;
  const spawnOffset = (child: TranscriptChild) =>
    turn?.wholeTurn ? child.spawn!.turnTextOffset : child.spawn!.textOffset;
  const result: (RunBlock<P> | ChildBlock)[] = [];
  let offset = 0;
  const seenCalls = new Set<string | undefined>();
  for (const block of blocks) {
    if (block.type === 'tool-call-run') {
      for (const call of block.calls) seenCalls.add(call.part.toolCallId);
      // #4266: narration a settled turn folded into this run was counted in
      // the spawn's text offset, so it is counted here too; otherwise the
      // offset lands that many characters into the text after the run.
      for (const { part } of block.interludes ?? [])
        if (part.type === 'text' && typeof part.content === 'string')
          offset += part.content.length;
    }
    if (
      block.type !== 'content-part' ||
      block.part.type !== 'text' ||
      typeof block.part.content !== 'string'
    ) {
      result.push(block);
      continue;
    }
    const text = block.part.content;
    let start = 0;
    while (
      pending.length &&
      spawnOffset(pending[0][1]) <= offset + text.length &&
      (!pending[0][1].spawn!.afterToolCallId ||
        seenCalls.has(pending[0][1].spawn!.afterToolCallId))
    ) {
      const [key, child] = pending.shift()!;
      const end = Math.max(start, spawnOffset(child) - offset);
      if (end > start)
        result.push({
          ...block,
          key: `subagent-text:${block.index}:${start}`,
          part: { ...block.part, content: text.slice(start, end) },
        });
      result.push({ type: 'subagent', key, child });
      start = end;
    }
    if (start < text.length)
      result.push({
        ...block,
        key: `subagent-text:${block.index}:${start}`,
        part: { ...block.part, content: text.slice(start) },
      });
    offset += text.length;
  }
  for (const [key, child] of pending)
    result.push({ type: 'subagent', key, child });
  return result;
}
