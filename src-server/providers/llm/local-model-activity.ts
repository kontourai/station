import type {
  LanguageModelV3,
  LanguageModelV3StreamPart,
} from '@ai-sdk/provider';
import { wrapLanguageModel } from 'ai';
import { DEFAULT_OLLAMA_BASE_URL } from '../../constants.js';
import { isLoopbackAuthority } from '../../security/runtime-request-security.js';

// Different model names can occupy the same Ollama server. Count only live
// generation calls and keep no prompt, response or session identifiers.
const answering = new Map<string, number>();
function localPort(address: unknown) {
  try {
    const url = new URL(String(address || DEFAULT_OLLAMA_BASE_URL));
    if (isLoopbackAuthority(url.host))
      return url.port || (url.protocol === 'https:' ? '443' : '80');
  } catch {
    /* The provider owns configuration errors. */
  }
  return undefined;
}

export function localModelAnswering(address: unknown) {
  const port = localPort(address);
  return !!port && answering.has(port);
}

export function observeLocalAnswers(
  model: LanguageModelV3,
  address: string,
): LanguageModelV3 {
  const port = localPort(address);
  if (!port) return model;
  const begin = () => {
    answering.set(port, (answering.get(port) ?? 0) + 1);
    return () => {
      const left = (answering.get(port) ?? 1) - 1;
      if (left) answering.set(port, left);
      else answering.delete(port);
    };
  };
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v3',
      wrapGenerate: async ({ doGenerate }) => {
        const finish = begin();
        try {
          return await doGenerate();
        } finally {
          finish();
        }
      },
      wrapStream: async ({ doStream }) => {
        const finish = begin();
        try {
          const result = await doStream();
          const copy = new TransformStream<
            LanguageModelV3StreamPart,
            LanguageModelV3StreamPart
          >();
          void result.stream.pipeTo(copy.writable).then(finish, finish);
          return { ...result, stream: copy.readable };
        } catch (error) {
          finish();
          throw error;
        }
      },
    },
  });
}
