import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';

/** Read each candidate at most once under the adapter's existing read lease. */
export function readRecordBatch(
  ids: string[],
  limit: number,
  read: (id: string) => KitRecord | null,
) {
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new RangeError('Invalid record limit');
  const records: KitRecord[] = [];
  const candidates = ids.sort().slice(0, limit);
  for (const id of candidates) {
    const record = read(id);
    if (record) records.push(record);
  }
  return { records, examined: candidates.length, hasMore: ids.length > limit };
}
