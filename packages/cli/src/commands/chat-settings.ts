import {
  continueExecutionMessage,
  getConversationWorkState,
  renameChat,
  resolveChatOpen,
  setConversationWorkState,
  setSessionEngineMode,
} from '@kontourai/station-sdk/client';
import { ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { lookupChat } from './chat-inspection-summary.js';
import {
  id,
  message,
  type RegisterChatTool,
  turnKey,
} from './chat-mcp-tools.js';
import { handoffChat } from './chat-orchestration.js';

const change = z.union([
  z.strictObject({
    title: z.string().trim().max(160),
    replaceManualTitle: z.boolean().optional(),
  }),
  z.strictObject({ pinned: z.boolean() }),
  z.strictObject({ settled: z.boolean() }),
  z.strictObject({ snoozeUntil: z.number().int().positive().nullable() }),
]);

export function registerSettings(register: RegisterChatTool, base: string) {
  register(
    'update_chat',
    'Change one chat property for the paired person. Use an empty title to reset, snoozeUntil in epoch ms or null to wake. Inbox actions require Open and Settled inbox access.',
    { chatId: id, change },
    async ({ chatId, change }, opts) => {
      const chat = await lookupChat(base, chatId, opts, 'title' in change);
      if (!chat) throw new ProtocolError(-32602, 'Choose a visible chat.');
      if ('title' in change) {
        if (
          !chat.agentSlug ||
          chat.canRename === false ||
          (chat.titleSource === 'user' && !change.replaceManualTitle)
        )
          throw new ProtocolError(
            -32602,
            'Check rename access. Replacing a manual title requires replaceManualTitle.',
          );
        const result = await renameChat(
          base,
          id.parse(chat.agentSlug),
          chatId,
          change.title,
          opts,
        );
        return { chatId, updated: 'title', title: result.title };
      }
      if ('snoozeUntil' in change) {
        const state = await getConversationWorkState(base, opts);
        if (state?.snoozeSnapshot === undefined || !state.snoozes)
          throw new ProtocolError(
            -32602,
            'Snoozing requires a host with inbox snooze sync enabled.',
          );
        await setConversationWorkState(
          base,
          chatId,
          {
            snoozeUntil: change.snoozeUntil,
            snapshot: state.snoozeSnapshot,
            expectedRevision: state.snoozes[chatId]?.revision ?? 0,
          },
          opts,
        );
        return { chatId, updated: 'snoozeUntil' };
      }
      await setConversationWorkState(
        base,
        chatId,
        'settled' in change
          ? change.settled
          : { pinned: change.pinned, ago: 0 },
        opts,
      );
      return { chatId, updated: 'settled' in change ? 'settled' : 'pinned' };
    },
    true,
    { chatId: z.string(), updated: z.string(), title: z.string().optional() },
  );

  register(
    'configure_chat',
    'Apply an advertised engine mode without a turn, or send an explicit message with a model override or agent handoff. Messages can run tools and incur charges.',
    {
      chatId: id,
      configuration: z.union([
        z.strictObject({ modeId: id }),
        z.strictObject({
          agentSlug: id,
          model: id.optional(),
          message,
          clientTurnId: turnKey,
        }),
        z.strictObject({ model: id, message, clientTurnId: turnKey }),
      ]),
    },
    async ({ chatId, configuration }, opts) => {
      if ('modeId' in configuration) {
        const chat = await resolveChatOpen(base, chatId, opts);
        if (chat?.status !== 'resolved')
          throw new ProtocolError(-32602, 'The chat has no current execution.');
        const sessionId = id.parse(chat.currentSessionId);
        return {
          chatId,
          sessionId,
          ...(await setSessionEngineMode(
            base,
            sessionId,
            configuration.modeId,
            opts,
          )),
        };
      }
      if ('agentSlug' in configuration)
        return handoffChat(base, { chatId, ...configuration }, opts);
      const { model, ...input } = configuration;
      const result = await continueExecutionMessage(
        base,
        chatId,
        { ...input, model: { override: model } },
        opts,
      );
      return {
        chatId: result.conversationId,
        sessionId: result.sessionId,
        turnId: result.providerTurnId,
        clientTurnId: result.clientTurnId,
      };
    },
    true,
    {
      chatId: z.string(),
      sessionId: z.string().optional(),
      turnId: z.string().optional(),
      state: z.string().optional(),
      clientTurnId: z.string().optional(),
    },
  );
}
