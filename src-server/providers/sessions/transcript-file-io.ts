import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import {
  createZstdDecompress,
  constants as zlib,
  zstdDecompressSync,
} from 'node:zlib';
import type { ProviderSessionSourceAffinity } from '@kontourai/station-contracts/provider';

export interface TranscriptConfigHomeIdentity {
  affinity: ProviderSessionSourceAffinity;
  canonicalRoot: string;
}

/**
 * Derive a non-path identity for one configured transcript home. This reads
 * only directory metadata: no config, credentials, or transcript bytes.
 */
export function deriveConfigHomeAffinity(
  namespace: string,
  configuredRoot: string,
): TranscriptConfigHomeIdentity | null {
  if (!/^[a-z][a-z0-9-]{0,63}$/u.test(namespace)) return null;
  try {
    const canonicalRoot = realpathSync(configuredRoot);
    const stat = lstatSync(canonicalRoot);
    if (!stat.isDirectory()) return null;
    const ref = createHash('sha256')
      .update(
        JSON.stringify([
          'station-transcript-config-home-v1',
          namespace,
          canonicalRoot,
          stat.dev,
          stat.ino,
        ]),
      )
      .digest('hex');
    return {
      affinity: Object.freeze({ kind: namespace, ref }),
      canonicalRoot,
    };
  } catch {
    return null;
  }
}

/** Resolve only an exact, currently configured home identity. */
export function resolveConfigHomeAffinity(
  namespace: string,
  configuredRoot: string,
  affinity: ProviderSessionSourceAffinity | undefined,
): string | null {
  if (
    !affinity ||
    affinity.kind !== namespace ||
    !/^[a-f0-9]{64}$/u.test(affinity.ref)
  ) {
    return null;
  }
  const current = deriveConfigHomeAffinity(namespace, configuredRoot);
  return current && current.affinity.ref === affinity.ref
    ? current.canonicalRoot
    : null;
}

/** Compressed bytes read first, then at most, for a leading line. */
const COMPRESSED_HEAD_BYTES = 64 * 1024;
/** A zstd block holds at most 128 KiB, so a line can wait on one more. */
const ZSTD_BLOCK_BYTES = 128 * 1024;
/** Decoded bytes a leading-line read may produce before it is refused. */
const DECODED_HEAD_MAX_BYTES = 16 * 1024 * 1024;

/**
 * {@link readLeadingLine} for a zstd-compressed transcript: decodes a bounded
 * prefix, so a large file costs the same as a small one.
 */
function readCompressedLeadingLine(
  path: string,
  maxLineBytes: number,
): string | null | undefined {
  return withTranscriptFile(path, (descriptor) => {
    const size = fstatSync(descriptor).size;
    const most = maxLineBytes + 2 * ZSTD_BLOCK_BYTES;
    for (const budget of [COMPRESSED_HEAD_BYTES, most]) {
      const prefix = Buffer.alloc(Math.min(size, budget));
      let filled = 0;
      while (filled < prefix.length) {
        const count = readSync(
          descriptor,
          prefix,
          filled,
          prefix.length - filled,
          filled,
        );
        if (count === 0) break;
        filled += count;
      }
      const whole = filled >= size;
      const decoded = zstdDecompressSync(prefix.subarray(0, filled), {
        // A cut prefix is expected; a cut whole file is a damaged one.
        finishFlush: whole ? zlib.ZSTD_e_end : zlib.ZSTD_e_flush,
        maxOutputLength: DECODED_HEAD_MAX_BYTES,
      });
      const newline = decoded.indexOf(0x0a);
      const end = newline < 0 ? decoded.length : newline;
      if (end > maxLineBytes) return null;
      if (newline >= 0 || whole)
        return decoded.subarray(0, end).toString('utf8').trim() || undefined;
    }
    return null;
  });
}

/** Decoded bytes one compressed transcript may hold before it is refused. */
const DECODED_TRANSCRIPT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const DECODED_SIZES_MAX = 1024;
/** Decoded size per file revision, so a fully read one is not decoded again. */
const decodedSizes = new Map<string, number>();

/**
 * {@link readWindow} for a zstd-compressed transcript, with its decoded size.
 * Decodes from the start in a stream, holding only the window, and off the
 * event loop. The size is learned once per file revision; after that a read
 * stops at the end of its window and a read at the end decodes nothing.
 * Throws for a damaged file and for one past the decoded ceiling.
 */
export async function readCompressedWindow(
  path: string,
  offset: number,
  length: number,
): Promise<{ content: Buffer; size: number }> {
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink())
    throw new Error('Transcript source is not a regular file.');
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino
    )
      throw new Error('Transcript source changed during secure open.');
    const revision = JSON.stringify([
      opened.dev,
      opened.ino,
      opened.size,
      opened.mtimeMs,
    ]);
    const known = decodedSizes.get(revision);
    if (known !== undefined && offset >= known)
      return { content: Buffer.alloc(0), size: known };
    const parts: Buffer[] = [];
    let position = 0;
    for await (const chunk of decodedZstdChunks(handle)) {
      const from = Math.max(offset - position, 0);
      const to = Math.min(offset + length - position, chunk.length);
      if (to > from) parts.push(chunk.subarray(from, to));
      position += chunk.length;
      if (position > DECODED_TRANSCRIPT_MAX_BYTES)
        throw new Error('Compressed transcript is too large to read.');
      if (known !== undefined && position >= offset + length) break;
    }
    const size = known ?? position;
    if (known === undefined) {
      decodedSizes.set(revision, size);
      if (decodedSizes.size > DECODED_SIZES_MAX) {
        const oldest = decodedSizes.keys().next().value;
        if (oldest !== undefined) decodedSizes.delete(oldest);
      }
    }
    return { content: Buffer.concat(parts), size };
  } finally {
    await handle.close();
  }
}

/** An open zstd file's decoded bytes. The caller still closes the handle. */
export async function* decodedZstdChunks(
  handle: FileHandle,
): AsyncGenerator<Buffer> {
  const source = handle.createReadStream({ autoClose: false, start: 0 });
  const decoder = createZstdDecompress();
  // Either side's failure destroys the other and reaches the loop below.
  pipeline(source, decoder, () => undefined);
  try {
    for await (const chunk of decoder) yield chunk as Buffer;
  } finally {
    source.destroy();
    decoder.destroy();
  }
}

/** Bounded regular-file reads shared by external transcript adapters. */
export function readLeadingLine(
  path: string,
  maxLineBytes: number,
): string | null | undefined {
  if (path.endsWith('.zst'))
    return readCompressedLeadingLine(path, maxLineBytes);
  return withTranscriptFile(path, (descriptor) => {
    const chunks: Buffer[] = [];
    let offset = 0;
    while (offset <= maxLineBytes) {
      const chunk = Buffer.alloc(Math.min(4096, maxLineBytes + 1 - offset));
      let filled = 0;
      while (filled < chunk.length) {
        const bytesRead = readSync(
          descriptor,
          chunk,
          filled,
          chunk.length - filled,
          offset,
        );
        const newline = chunk
          .subarray(filled, filled + bytesRead)
          .indexOf(0x0a);
        if (bytesRead === 0 || newline >= 0) {
          chunks.push(chunk.subarray(0, filled + Math.max(newline, 0)));
          // Decode only after joining: a UTF-8 code point can cross reads.
          return Buffer.concat(chunks).toString('utf8').trim() || undefined;
        }
        filled += bytesRead;
        offset += bytesRead;
      }
      chunks.push(chunk);
    }
    return null;
  });
}

export interface LeadingLineScanLimits {
  /** Lines offered to the visitor before the scan refuses to continue. */
  maxLines: number;
  /** A longer line is skipped and offered as `null`, never parsed. */
  maxLineBytes: number;
  /** Total bytes the scan may read, including skipped oversized lines. */
  maxBytes: number;
}

export type LeadingLineScanEnd =
  | 'stopped'
  | 'eof'
  | 'line_count'
  | 'byte_budget';

const LEADING_SCAN_CHUNK_BYTES = 32 * 1024;

/**
 * Offer a file's leading lines, in order, to `visit` until it returns true.
 * Blank lines are not offered; an over-long line is offered as `null`. Every
 * read goes through `readWindow`, and the scan never reads past `maxBytes`.
 */
export function scanLeadingLines(
  path: string,
  limits: LeadingLineScanLimits,
  visit: (line: string | null) => boolean,
): LeadingLineScanEnd {
  let base = 0;
  let buffer: Buffer = Buffer.alloc(0);
  let oversized = false;
  let offered = 0;
  const offer = (line: string | null): LeadingLineScanEnd | undefined => {
    if (line === '') return undefined;
    if (offered >= limits.maxLines) return 'line_count';
    offered += 1;
    return visit(line) ? 'stopped' : undefined;
  };
  for (;;) {
    const newline = buffer.indexOf(0x0a);
    if (newline >= 0) {
      const line = oversized
        ? null
        : newline > limits.maxLineBytes
          ? null
          : buffer.subarray(0, newline).toString('utf8').trim();
      oversized = false;
      base += newline + 1;
      buffer = buffer.subarray(newline + 1);
      const end = offer(line);
      if (end) return end;
      continue;
    }
    if (buffer.length > limits.maxLineBytes) {
      oversized = true;
      base += buffer.length;
      buffer = Buffer.alloc(0);
    }
    const readFrom = base + buffer.length;
    if (readFrom >= limits.maxBytes) return 'byte_budget';
    const chunk = readWindow(
      path,
      readFrom,
      Math.min(LEADING_SCAN_CHUNK_BYTES, limits.maxBytes - readFrom),
    );
    if (chunk.length === 0) {
      // An unterminated final line is still a complete leading record here.
      const tail =
        oversized || buffer.length > limits.maxLineBytes
          ? null
          : buffer.toString('utf8').trim();
      if (buffer.length > 0 || oversized) {
        const end = offer(tail);
        if (end) return end;
      }
      return 'eof';
    }
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
  }
}

export function readWindow(
  path: string,
  offset: number,
  length: number,
): Buffer {
  return withTranscriptFile(path, (descriptor) => {
    const content = Buffer.alloc(length);
    const bytesRead = readSync(descriptor, content, 0, length, offset);
    return content.subarray(0, bytesRead);
  });
}

function withTranscriptFile<T>(
  path: string,
  read: (descriptor: number) => T,
): T {
  // O_NOFOLLOW plus the descriptor identity check closes final-component swaps.
  // Replacing a parent directory after discovery remains a local-trust residual
  // on platforms without openat-style directory handles.
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error('Transcript source is not a regular file.');
  }
  const descriptor = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const opened = fstatSync(descriptor);
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino
    ) {
      throw new Error('Transcript source changed during secure open.');
    }
    return read(descriptor);
  } finally {
    closeSync(descriptor);
  }
}
