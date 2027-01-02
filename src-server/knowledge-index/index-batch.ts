import type { IEmbeddingProvider } from '@kontourai/station-contracts/knowledge-index';
import { EmbeddingRequestError } from '../providers/llm/embedding-http.js';

export type IndexActivity = 'idle' | 'busy' | 'same-model';

function refusedInput(error: unknown) {
  const status =
    error instanceof EmbeddingRequestError
      ? error.status
      : (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata
          ?.httpStatusCode;
  return status === 400 || status === 413 || status === 422;
}

const outsideLimit = 2_000_000;
const batchSize = 32;

/** One provider call at most per tick, including retries and bisections.
 * An empty result means wait, a null vector means skip just this input. */
export class IndexBatch {
  private readonly usage: { at: number; chars: number }[] = [];
  private last = -Infinity;
  private limit = batchSize;
  refused = 0;
  private checking = false;
  private confirmed = false;
  reset() {
    this.refused = 0;
    this.limit = batchSize;
    this.checking = this.confirmed = false;
  }
  private blockedUntil = 0;
  ready(outside: boolean, activity: IndexActivity) {
    const now = Date.now();
    return (
      activity !== 'same-model' &&
      (activity !== 'busy' || now - this.last >= 60_000) &&
      (!outside || now >= this.blockedUntil)
    );
  }
  async send(
    model: IEmbeddingProvider,
    outside: boolean,
    activity: IndexActivity,
    texts: string[],
  ): Promise<(number[] | null)[]> {
    const now = Date.now();
    if (!this.ready(outside, activity)) return [];
    while (this.usage.length && this.usage[0].at <= now - 3600_000)
      this.usage.shift();
    const remaining = outside
      ? outsideLimit - this.usage.reduce((n, row) => n + row.chars, 0)
      : Infinity;
    // Titan's API accepts a single text per HTTP request.
    const count = model.id === 'bedrock-embedding' ? 1 : this.limit;
    let chars = 0;
    const batch: string[] = [];
    // Distinguish a rejected input from a broken model configuration.
    // A short neutral probe gets its own tick and the same budget. Retry the
    // original after the probe succeeds, in case the configuration was fixed.
    const checking = this.checking;
    for (const text of checking ? ['Search'] : texts.slice(0, count)) {
      if (chars + text.length > remaining) break;
      chars += text.length;
      batch.push(text);
    }
    if (!batch.length) {
      if (outside && this.usage.length)
        this.blockedUntil = this.usage[0].at + 3600_000;
      return [];
    }
    if (outside) this.usage.push({ at: now, chars });
    this.last = now;
    try {
      const vectors = await model.embed(batch);
      if (
        vectors.length !== batch.length ||
        vectors.some((v) => !v?.length || !v.every(Number.isFinite))
      )
        throw new Error('No usable embedding');
      this.checking = false;
      this.confirmed = checking;
      this.limit = checking ? 1 : batchSize;
      return checking ? [] : vectors;
    } catch (error) {
      if (checking || !refusedInput(error)) {
        this.confirmed = false;
        throw error;
      }
      if (batch.length === 1 && !this.confirmed) {
        this.checking = true;
        return [];
      }
      this.confirmed = false;
      if (batch.length === 1) {
        this.limit = batchSize;
        this.refused++;
        return [null];
      }
      this.limit = Math.ceil(batch.length / 2);
      return [];
    }
  }
}
