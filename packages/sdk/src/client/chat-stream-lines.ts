/** Decode complete /chat lines, leaving an unterminated tail unread at EOF. */
export function createChatLineDecoder() {
  const decoder = new TextDecoder();
  let line = '';
  let prefix = '';
  const fragments: string[] = [];

  return (chunk: Uint8Array): string[] => {
    // Split only new text. A large tool result may span thousands of reads.
    const lines = decoder.decode(chunk, { stream: true }).split('\n');
    const tail = lines.pop();
    if (lines.length && line) {
      lines[0] = line + lines[0];
      line = '';
      prefix = '';
      fragments.length = 0;
    }
    if (tail) {
      // Keep the whole line subject to the engine's string limit on every read.
      line += tail;
      fragments.push(tail);
      // Compact only the new suffix so tiny reads don't retain one string each.
      if (line.length - prefix.length >= 1024) {
        prefix += fragments.join('');
        line = prefix;
        fragments.length = 0;
      }
    }
    return lines;
  };
}
