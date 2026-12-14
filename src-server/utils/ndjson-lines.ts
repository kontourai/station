import { StringDecoder } from 'node:string_decoder';

/**
 * Newline-delimited JSON framing that splits on `\n` only.
 *
 * `node:readline` also ends a line at U+2028, U+2029 and a lone `\r`. JSON
 * allows raw U+2028/U+2029 inside strings, and neither `JSON.stringify` nor
 * serde_json escapes them, so readline cuts any record whose text contains one
 * into two unparseable halves. These readers keep such records whole.
 *
 * A trailing `\r` is dropped so `\r\n` input frames the same way. Buffer
 * chunks decode through one `StringDecoder`, so a UTF-8 sequence split across
 * chunks is reassembled. A final line without a newline is emitted at end of
 * input when it is non-empty. A bounded reader discards the entire oversized
 * frame through its newline, even if its suffix looks like another record.
 */
export function createNdjsonLineSplitter(
  onLine: (line: string) => void,
  limit?: { maxChars: number; onOverflow: () => void },
): {
  write(chunk: Buffer | string): void;
  end(): void;
} {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let dropping = false;
  function accept(text: string, final: boolean) {
    // Scan each chunk once and commit its tail before invoking callbacks.
    // A throwing handler must never prefix an already delivered frame to the next one.
    const ready: (string | null)[] = [];
    let start = 0;
    for (;;) {
      const newline = text.indexOf('\n', start);
      const end = newline < 0 ? text.length : newline;
      if (!dropping) {
        if (limit && pending.length + end - start > limit.maxChars) {
          pending = '';
          dropping = true;
          ready.push(null);
        } else pending += text.slice(start, end);
      }
      if (newline < 0 && !final) break;
      if (!dropping && (newline >= 0 || pending.length > 0))
        ready.push(pending);
      pending = '';
      dropping = false;
      if (newline < 0) break;
      start = newline + 1;
    }
    for (const line of ready) {
      if (line === null) limit?.onOverflow();
      else onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
    }
  }
  return {
    write(chunk) {
      accept(typeof chunk === 'string' ? chunk : decoder.write(chunk), false);
    },
    end() {
      accept(decoder.end(), true);
    },
  };
}

/**
 * Calls `onLine` for every `\n`-terminated line of `stream`, plus a final
 * unterminated line at `end`. Returns a detach function that stops delivery.
 */
export function onNdjsonLines(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
): () => void {
  let detached = false;
  const splitter = createNdjsonLineSplitter((line) => {
    if (!detached) onLine(line);
  });
  const onData = (chunk: Buffer | string) => splitter.write(chunk);
  const onEnd = () => splitter.end();
  stream.on('data', onData);
  stream.on('end', onEnd);
  return () => {
    detached = true;
    stream.removeListener('data', onData);
    stream.removeListener('end', onEnd);
  };
}

/** Async-iterates the `\n`-delimited lines of `source` (e.g. a file stream). */
export async function* readNdjsonLines(
  source: AsyncIterable<Buffer | string>,
): AsyncGenerator<string> {
  let lines: string[] = [];
  const splitter = createNdjsonLineSplitter((line) => lines.push(line));
  for await (const chunk of source) {
    splitter.write(chunk);
    if (lines.length === 0) continue;
    const ready = lines;
    lines = [];
    yield* ready;
  }
  splitter.end();
  yield* lines;
}
