import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  continueExecutionMessage,
  interruptTurn,
  queueExecutionMessage,
  resolveChatOpen,
  sendExecutionMessage,
  steerTurn,
  waitForSession,
} from '@kontourai/station-sdk/client';
import { ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { lookupChat } from './chat-inspection-summary.js';
import {
  type ChatRequestOptions,
  id,
  message,
  type RegisterChatTool,
  turnKey,
} from './chat-mcp-tools.js';
import { registerSettings } from './chat-settings.js';

const observed = {
  chatId: id,
  turnId: id.describe('The exact openTurnId returned by wait_for_chat.'),
  sessionId: id.describe('The sessionId from the same observation.'),
};

async function observedSession(
  base: string,
  input: { chatId: string; turnId: string; sessionId: string },
  opts: ChatRequestOptions,
) {
  const chat = await resolveChatOpen(base, input.chatId, opts);
  const turn =
    chat?.status === 'resolved' ? chat.activity?.openTurn : undefined;
  if (
    !turn ||
    turn.turnId !== input.turnId ||
    !turn.threadId ||
    turn.threadId !== input.sessionId ||
    chat?.status !== 'resolved' ||
    chat.currentSessionId !== turn.threadId
  )
    throw new ProtocolError(
      -32602,
      'The observed turn is no longer current. Read the chat again.',
    );
  return turn.threadId;
}

const receipt = {
  chatId: z.string(),
  sessionId: z.string(),
  turnId: z.string(),
  clientTurnId: z.string(),
};

export function registerControls(register: RegisterChatTool, base: string) {
  register(
    'start_chat',
    'Start a chat with its first message. May run tools and incur provider charges.',
    {
      agentSlug: id,
      projectSlug: id.optional(),
      model: id.optional(),
      message,
      clientTurnId: turnKey,
    },
    async ({ agentSlug, projectSlug, model, ...input }, opts) => {
      const result = await sendExecutionMessage(
        base,
        {
          ...input,
          target: {
            agent: agentId(agentSlug),
            ...(projectSlug
              ? { workspace: { kind: 'project', projectSlug } }
              : {}),
            ...(model ? { model: { override: model } } : {}),
          },
        },
        opts,
      );
      return {
        ...result,
        chatId: result.conversationId,
        turnId: result.providerTurnId,
      };
    },
    true,
    receipt,
  );

  register(
    'send_message',
    'Continue a chat. Specify chatId or the legacy conversationId. May run tools and incur charges. A queued message is held by Station, do not resend it.',
    {
      chatId: id.optional(),
      conversationId: id.optional(),
      message,
      clientTurnId: turnKey,
      whenBusy: z.enum(['queue', 'refuse']).optional(),
    },
    async ({ chatId, conversationId, whenBusy, ...input }, opts) => {
      const target = chatId ?? conversationId;
      if (!target || (chatId && conversationId))
        throw new ProtocolError(
          -32602,
          'Supply exactly one of chatId and conversationId.',
        );
      if (whenBusy === 'queue') {
        const chat = await lookupChat(base, target, opts);
        if (!chat?.agentSlug)
          throw new ProtocolError(
            -32602,
            'Queueing requires a chat with an agent.',
          );
        const result = await queueExecutionMessage(
          base,
          {
            ...input,
            conversationId: target,
            target: { agent: chat.agentSlug },
          },
          opts,
        );
        return result.outcome === 'queued'
          ? { chatId: target, ...result }
          : {
              ...result.receipt,
              outcome: 'started',
              chatId: target,
              turnId: result.receipt.providerTurnId,
              clientTurnId: input.clientTurnId,
            };
      }
      const result = await continueExecutionMessage(base, target, input, opts);
      return chatId
        ? {
            ...result,
            chatId: result.conversationId,
            turnId: result.providerTurnId,
          }
        : result;
    },
    true,
    {
      chatId: z.string().optional(),
      conversationId: z.string().optional(),
      clientTurnId: z.string(),
      turnId: z.string().optional(),
      outcome: z.string().optional(),
    },
  );

  register(
    'wait_for_chat',
    'Observe the current execution until a turn settles or the chat goes idle. A timeout leaves work running. Reuse eventCursor with its sessionId. On sessionChanged start a fresh wait.',
    {
      chatId: id,
      until: z.enum(['turn-settled', 'idle']).optional(),
      timeoutMs: z.number().int().min(1).max(20000).optional(),
      sessionId: id.optional(),
      afterEventCursor: z.number().int().nonnegative().optional(),
    },
    async (
      {
        chatId,
        until = 'turn-settled',
        timeoutMs = 1000,
        sessionId,
        afterEventCursor,
      },
      opts,
    ) => {
      if (afterEventCursor !== undefined && !sessionId)
        throw new ProtocolError(
          -32602,
          'A cursor requires the observed sessionId.',
        );
      const chat = await resolveChatOpen(base, chatId, opts);
      if (chat?.status !== 'resolved')
        throw new ProtocolError(-32602, 'The chat has no current execution.');
      const current = id.parse(chat.currentSessionId);
      if (sessionId && current !== sessionId)
        return { chatId, sessionId: current, sessionChanged: true };
      const result = await waitForSession(
        base,
        current,
        { until, timeoutMs, afterEventCursor },
        { ...opts, timeoutMs: timeoutMs + 5000 },
      );
      return { ...result, chatId, sessionChanged: result.superseded === true };
    },
    false,
    {
      chatId: z.string(),
      sessionId: z.string(),
      sessionChanged: z.boolean(),
      openTurnId: z.string().optional(),
      eventCursor: z.number().optional(),
      settled: z.boolean().optional(),
      timedOut: z.boolean().optional(),
      state: z.string().optional(),
    },
  );

  register(
    'steer_chat',
    'Guide the exact running turn observed with wait_for_chat. Never replay an indeterminate delivery as a new input.',
    { ...observed, message, clientInputId: turnKey },
    async (input, opts) => {
      const threadId = await observedSession(base, input, opts);
      const result = await steerTurn(
        base,
        {
          threadId,
          turnId: input.turnId,
          text: input.message,
          clientInputId: input.clientInputId,
        },
        opts,
      );
      return { ...result, chatId: input.chatId };
    },
    true,
    { chatId: z.string(), outcome: z.string(), clientInputId: z.string() },
  );
  register(
    'interrupt_chat',
    'Ask Station to interrupt the exact observed turn. Check the result before assuming it stopped.',
    observed,
    async (input, opts) => {
      const threadId = await observedSession(base, input, opts);
      const result = await interruptTurn(
        base,
        { threadId, turnId: input.turnId },
        opts,
      );
      return {
        chatId: input.chatId,
        sessionId: threadId,
        turnId: input.turnId,
        result,
      };
    },
    true,
    {
      chatId: z.string(),
      sessionId: z.string(),
      turnId: z.string(),
      result: z.unknown(),
    },
  );
  registerSettings(register, base);
}
