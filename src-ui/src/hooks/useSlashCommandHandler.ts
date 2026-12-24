import { useRunSkill, useSkillDetailReader } from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import {
  activeChatsStore,
  useActiveChatActions,
} from '../contexts/ActiveChatsContext';
import { useAgents } from '../contexts/AgentsContext';
import { useApiBase } from '../contexts/ApiBaseContext';
import { navigationStore } from '../contexts/navigation-store';
import type { SlashCommandContext } from '../slashCommands/dispatch';
import { usageCommandPath } from '../slashCommands/usage';
import { describeStationFailure } from '../utils/stationFailure';

export function useSlashCommandHandler() {
  const { apiBase } = useApiBase();
  const { updateChat, addEphemeralMessage } = useActiveChatActions();
  const agents = useAgents();
  const queryClient = useQueryClient();
  const runSkillMutation = useRunSkill();
  const readSkillDetail = useSkillDetailReader();

  return useCallback(
    async (
      sessionId: string,
      command: string,
      context: SlashCommandContext,
    ) => {
      const chatState = activeChatsStore.getSnapshot()[sessionId];
      if (!chatState) return false;
      // Only the command's own line: what was typed after it stays. One picked
      // while half typed ("/he" for "/help") leaves nothing.
      const takeLine = () => {
        const typed = activeChatsStore.getSnapshot()[sessionId]?.input ?? '';
        const after = typed.startsWith(command)
          ? typed.slice(command.length)
          : typed;
        updateChat(sessionId, {
          input: command.startsWith(typed) ? '' : after,
        });
      };
      const usagePath = usageCommandPath(command, chatState.conversationId);
      if (usagePath) {
        takeLine();
        context.autocomplete.closeAll();
        navigationStore.navigate(usagePath, { chat: null });
        return true;
      }

      const agent = agents.find((item) => item.slug === chatState.agentSlug);
      if (agent?.engineConnectionType === 'acp') {
        takeLine();
        context.autocomplete.closeAll();
        return command;
      }
      try {
        const { dispatchSlashCommand } = await import(
          '../slashCommands/dispatch'
        );
        return dispatchSlashCommand(sessionId, command, context, {
          apiBase,
          chatState,
          agents,
          takeLine,
          updateChat,
          addEphemeralMessage,
          queryClient,
          runSkillMutation,
          readSkillDetail,
        });
      } catch (error) {
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'next-send',
          content: `Couldn't load Station's commands, so ${command} was not sent. Try again. (${describeStationFailure(error).body})`,
        });
        // Not run: the line stays in the composer to send again.
        context.autocomplete.closeAll();
        return true;
      }
    },
    [
      apiBase,
      agents,
      updateChat,
      addEphemeralMessage,
      queryClient,
      runSkillMutation,
      readSkillDetail,
    ],
  );
}
