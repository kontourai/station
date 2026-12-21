import { normalizePromptSuggestion } from '@kontourai/station-contracts/runtime-events';
import { useConfigQuery } from '@kontourai/station-sdk';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatMessage } from '../../types';

export function promptSuggestionKey(
  apiBase: string,
  authority: string | undefined,
  threadId: string,
  turnId: string | undefined,
) {
  return ['prompt-suggestion', apiBase, authority, threadId, turnId] as const;
}

function replySuggestion(reply: string) {
  const end = reply.trimEnd();
  const lastLine = end.slice(end.lastIndexOf('\n') + 1);
  const step = /^(?:\*\*)?Next step:(?:\*\*)? (.+)$/i.exec(lastLine);
  if (step) return normalizePromptSuggestion(step[1]);
  const offer =
    /^(?:Would you like me to|Do you want me to|Shall I) (.+)\?$/i.exec(
      lastLine,
    );
  if (offer) {
    const action = offer[1];
    return normalizePromptSuggestion(
      `${action[0].toUpperCase()}${action.slice(1)}.`,
    );
  }
}

export function usePromptSuggestion(
  apiBase: string,
  authority: string | undefined,
  threadId: string,
  latest: ChatMessage | undefined,
) {
  // App owns the config read. Each composer only observes the cached setting.
  const { data: config } = useConfigQuery({ enabled: false });
  const client = useQueryClient();
  const eligible =
    config?.promptSuggestions === true &&
    authority &&
    latest?.role === 'assistant' &&
    latest.answerEligible &&
    !latest.rewound &&
    !latest.turnCutOff &&
    latest.sessionId === threadId &&
    latest.turnId;
  const queryKey = promptSuggestionKey(
    apiBase,
    authority,
    threadId,
    eligible || undefined,
  );
  // The stream can arrive before the durable transcript catches up. Null
  // remembers an explicit dismissal across remounts for this turn only.
  const { data } = useQuery<string | null>({ queryKey, queryFn: skipToken });
  if (!eligible || data === null) return;
  const text = replySuggestion(latest.content) ?? data;
  if (!text) return;
  return { text, dismiss: () => client.setQueryData(queryKey, null) };
}
