import { OllamaAdapter } from '../../providers/adapters/ollama-adapter.js';
import { generateSharedOllamaText } from '../../runtime/frameworks/shared-ollama.js';

/** A private text-only provider Session. Restore inline context from the
 * committed run on every turn, including the first turn after a restart.
 * Never publish a resumable general chat or consult the default connection. */
export async function sendFactoryTurn(input: {
  sessionId: string;
  instructions: string;
  modelId: string;
  prompt: string;
  signal: AbortSignal;
  current(): boolean;
}) {
  const {
    sessionId: threadId,
    modelId,
    instructions,
    prompt,
    signal,
    current,
  } = input;
  const adapter = new OllamaAdapter();
  let text = '';
  adapter.configureSteppedModelProvider(async (id) => {
    if (id !== threadId || !current())
      throw new Error('Factory session refused.');
    return {
      modelId,
      systemPrompt: instructions,
      llm: {
        async *createStream(opts) {
          if (
            opts.model !== modelId ||
            opts.messages.length !== 2 ||
            opts.messages[0]?.role !== 'system' ||
            opts.messages[0].content !== instructions ||
            opts.messages[1]?.role !== 'user' ||
            opts.messages[1].content !== prompt
          )
            throw new Error('Unexpected factory context.');
          const response = await generateSharedOllamaText({
            modelId,
            instructions,
            messages: [{ role: 'user', content: prompt }],
            current,
            signal: opts.signal
              ? AbortSignal.any([opts.signal, signal])
              : signal,
          });
          if (typeof response !== 'string' || !response.trim())
            throw new Error('Empty model answer.');
          text = response;
          yield { type: 'text-delta', content: text };
          yield {
            type: 'finish',
            finishReason: 'stop',
            reportedModel: modelId,
          };
        },
      },
    };
  });
  try {
    const session = await adapter.startSession({
      provider: 'ollama',
      threadId,
      modelId,
    });
    if (
      session.model !== modelId ||
      session.provider !== 'ollama' ||
      session.threadId !== threadId
    )
      throw new Error('Factory session mismatch.');
    const turn = await adapter.sendTurn({ threadId, input: prompt, modelId });
    if (
      !turn.turnId ||
      turn.threadId !== threadId ||
      !text ||
      !current() ||
      signal.aborted
    )
      throw new Error('Factory turn unavailable.');
    return { sessionId: threadId, turnId: turn.turnId, text };
  } finally {
    await adapter.stopSession(threadId);
  }
}
