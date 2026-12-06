import { useRunSkill, useSkillDetailReader } from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import {
  activeChatsStore,
  useActiveChatActions,
} from '../contexts/ActiveChatsContext';
import { useAgents } from '../contexts/AgentsContext';
import { useApiBase } from '../contexts/ApiBaseContext';
import type { SlashCommandContext } from '../slashCommands/dispatch';
import { runSideChatLine } from '../slashCommands/side-chat-command';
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
      // /side with the Side chats preview on is Station's on every engine,
      // whether or not a side chat can be made here, so it is read before an
      // engine's own passthrough and before any module loads, and never
      // reaches an engine. Asked alone it spends only the bare command; any
      // refusal leaves the line exactly as typed.
      const side = runSideChatLine(command, context.autocomplete.sideChat);
      if (side.kind !== 'not-side') {
        if (side.kind === 'refused')
          addEphemeralMessage(sessionId, {
            role: 'system',
            content: `/side didn’t run. ${side.reason}.`,
          });
        else updateChat(sessionId, { input: '' });
        context.autocomplete.closeAll();
        return true;
      }
      const agent = agents.find((item) => item.slug === chatState.agentSlug);
      if (agent?.engineConnectionType === 'acp') {
        updateChat(sessionId, { input: '' });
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
          updateChat,
          addEphemeralMessage,
          queryClient,
          runSkillMutation,
          readSkillDetail,
        });
      } catch (error) {
        addEphemeralMessage(sessionId, {
          role: 'system',
          content: `Could not load Station's commands, so ${command} was not sent. Try again. (${describeStationFailure(error).body})`,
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
