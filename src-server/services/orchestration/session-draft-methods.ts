/**
 * Event families that mean a conversation has had ACTIVITY and so cannot be a
 * Draft (#2310). Turn facts, because the conversation history's own message
 * count (`EventStore.projectConversationHistoryEvent`) counts exactly
 * `turn.started`/`turn.completed`, and "has messages" must not be decided two
 * ways. Content and tool events too (review L4): the nightly home holds a
 * continuation child that streamed text and started a tool with no
 * `turn.started` of its own, and output is not what a Draft looks like.
 */
export const DRAFT_ENDING_TURN_METHODS = [
  'turn.started',
  'turn.completed',
] as const;
export const DRAFT_ENDING_METHOD_PREFIXES = ['content.', 'tool.'] as const;
