import { createStreamTextSplitter } from './stream-text';

/** Decode complete /chat lines, leaving an unterminated tail unread at EOF. */
export function createChatLineDecoder() {
  const decoder = new TextDecoder();
  const split = createStreamTextSplitter('line');
  return (chunk: Uint8Array) => split(decoder.decode(chunk, { stream: true }));
}
