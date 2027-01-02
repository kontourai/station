/**
 * Bounds measured on the JSON-serialized form, shared by the station-control
 * reads that promise a byte cap (`read_conversation`, `get_session_digest`).
 * Measuring the serialized form matters because escaping inflates a control
 * character to six bytes (`\u001b`), so a raw length would let a page past
 * its cap.
 */

import { jsonCodeUnitBytes } from './json-text-bytes.js';

/** Bytes `value` occupies once serialized as JSON (escapes included). */
export function serializedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/**
 * The longest prefix of `text`, by whole code points, whose JSON-serialized
 * form fits `maxBytes`.
 */
export function clipSerialized(text: string, maxBytes: number): string {
  // Each UTF-16 unit costs at least one byte. Only serialize the whole
  // string when it could fit, including both JSON quotes.
  if (text.length + 2 <= maxBytes && serializedBytes(text) <= maxBytes)
    return text;

  let bytes = 2;
  let end = 0;
  while (end < text.length && bytes < maxBytes) {
    bytes += jsonCodeUnitBytes(text, end);
    if (bytes > maxBytes) break;
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  return text.slice(0, end);
}
