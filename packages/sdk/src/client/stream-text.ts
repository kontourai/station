/** Split decoded reads without rescanning an unfinished line or event. */
export function createStreamTextSplitter(unit: 'line' | 'event') {
  const delimiter = unit === 'event' ? /\r?\n\r?\n/ : '\n';
  let pending = '';
  let carry = '';
  let prefix = '';
  const fragments: string[] = [];

  return (chunk: string): string[] => {
    // Append before splitting so the engine's string limit covers the entire
    // read, even when it completes a delimiter or contains several events.
    const scanStart = pending.length - carry.length;
    pending += chunk;
    if (chunk.includes('\n')) {
      const parts = (carry + chunk).split(delimiter);
      const tail = parts.pop() ?? '';
      if (parts.length) {
        if (scanStart) parts[0] = pending.slice(0, scanStart + parts[0].length);
        pending = tail;
        prefix = tail;
        fragments.length = 0;
        if (unit === 'event') carry = tail.slice(-3);
        return parts;
      }
    }

    // Only the last three characters can begin a split CRLF CRLF delimiter.
    if (unit === 'event') {
      carry = chunk.length >= 3 ? chunk.slice(-3) : (carry + chunk).slice(-3);
    }
    if (chunk) {
      // Compact only the new suffix so tiny reads don't retain one string each.
      fragments.push(chunk);
      if (pending.length - prefix.length >= 1024) {
        if (fragments.length > 1) pending = prefix + fragments.join('');
        prefix = pending;
        fragments.length = 0;
      }
    }
    return [];
  };
}
