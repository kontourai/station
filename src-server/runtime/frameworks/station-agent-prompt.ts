import type { LanguageModelV3CallOptions } from '@ai-sdk/provider';
import type { ConversationPromptTokenBreakdown } from '@kontourai/station-contracts/conversation-context-boundary';
import {
  getToolName,
  isToolUIPart,
  type LanguageModelUsage,
  type UIMessage,
} from 'ai';

export function foldFinishedToolWork(messages: UIMessage[]): UIMessage[] {
  let boundary = messages.length - 1;
  while (boundary >= 0 && messages[boundary]?.role !== 'user') boundary--;
  const folded = new Set<string>();
  return messages.flatMap((message, index) => {
    if (message.role === 'user') folded.clear();
    if (index >= boundary || message.role !== 'assistant') return [message];
    const parts = message.parts.flatMap<UIMessage['parts'][number]>((part) => {
      if (!isToolUIPart(part) || part.providerExecuted) return [part];
      const outcome =
        part.state === 'output-available' && !part.preliminary
          ? 'completed'
          : part.state === 'output-error'
            ? 'failed'
            : part.state === 'output-denied'
              ? 'denied'
              : undefined;
      if (!outcome) return [part];
      // Step persistence and the final response can retain the same call.
      if (folded.has(part.toolCallId)) return [];
      folded.add(part.toolCallId);
      return [
        {
          type: 'text',
          text: `[Tool ${getToolName(part)} ${outcome}]`,
        },
      ];
    });
    return parts.length ? [{ ...message, parts }] : [];
  });
}

export function canonicalStationAgentTools(
  tools: LanguageModelV3CallOptions['tools'],
): LanguageModelV3CallOptions['tools'] {
  return (
    tools &&
    [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  );
}

export function reportedStationAgentCacheUsage(usage?: LanguageModelUsage) {
  const raw = usage?.raw;
  const details = raw?.prompt_tokens_details;
  const openAiRead =
    details && typeof details === 'object' && !Array.isArray(details)
      ? details.cached_tokens
      : undefined;
  const rawRead =
    openAiRead ??
    raw?.cache_read_input_tokens ??
    raw?.cacheReadInputTokens ??
    raw?.cachedContentTokenCount ??
    raw?.total_cached_tokens;
  const rawWrite =
    raw?.cache_creation_input_tokens ?? raw?.cacheWriteInputTokens;
  const read =
    usage?.inputTokenDetails?.cacheReadTokens ?? usage?.cachedInputTokens;
  const write = usage?.inputTokenDetails?.cacheWriteTokens;
  // The SDK's provider adapters can substitute zero for an omitted cache counter.
  return {
    cacheReadInputTokens:
      read && read > 0
        ? read
        : typeof rawRead === 'number'
          ? rawRead
          : undefined,
    cacheWriteInputTokens:
      write && write > 0
        ? write
        : typeof rawWrite === 'number'
          ? rawWrite
          : undefined,
  };
}

function estimate(value: unknown): number {
  return Math.ceil(
    (typeof value === 'string'
      ? value.length
      : (JSON.stringify(value)?.length ?? 0)) / 4,
  );
}

function isDelegation(name: string) {
  return name === 'delegate_task' || name.endsWith('__delegate_task');
}

export function estimateStationAgentPrompt(
  { prompt, tools }: LanguageModelV3CallOptions,
  turnContextTokens: number,
): ConversationPromptTokenBreakdown {
  const counts: ConversationPromptTokenBreakdown = {
    systemAndTools: tools?.length ? estimate(tools) : 0,
    memoryAndBrief: turnContextTokens,
    messages: 0,
    toolWork: 0,
    delegated: 0,
  };
  for (const message of prompt) {
    if (message.role === 'system') {
      counts.systemAndTools += estimate(message.content);
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'tool-call' || part.type === 'tool-result') {
        counts[isDelegation(part.toolName) ? 'delegated' : 'toolWork'] +=
          estimate(part);
      } else if (part.type === 'text') {
        const folded = /^\[Tool ([^\s\]]+) (?:completed|failed|denied)\]$/.exec(
          part.text,
        );
        if (message.role === 'assistant' && folded) {
          counts[isDelegation(folded[1]!) ? 'delegated' : 'toolWork'] +=
            estimate(part.text);
        } else {
          counts.messages += estimate(part.text);
        }
      }
    }
  }
  counts.messages = Math.max(0, counts.messages - turnContextTokens);
  return counts;
}
