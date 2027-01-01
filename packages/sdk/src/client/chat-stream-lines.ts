/** Decode complete /chat lines, leaving an unterminated tail unread at EOF. */
export function createChatLineDecoder() {
  const decoder = new TextDecoder();
  const blocks: string[] = [];
  const fragments: string[] = [];

  return (chunk: Uint8Array): string[] => {
    // Split only new text. A large tool result may span thousands of reads.
    const lines = decoder.decode(chunk, { stream: true }).split('\n');
    const tail = lines.pop();
    if (lines.length && (blocks.length || fragments.length)) {
      fragments.push(lines[0]);
      const parts = blocks.length ? blocks.concat(fragments) : fragments;
      lines[0] = parts.join('');
      blocks.length = 0;
      fragments.length = 0;
    }
    // Batch tiny reads without repeatedly copying earlier blocks.
    if (tail) fragments.push(tail);
    if (fragments.length === 1024) {
      blocks.push(fragments.join(''));
      fragments.length = 0;
    }
    return lines;
  };
}
