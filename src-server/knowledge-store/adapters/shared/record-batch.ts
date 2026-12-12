import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';

/** Read each candidate at most once under the adapter's existing read lease. */
export function readRecordBatch(
  ids: string[],
  limit: number,
  read: (id: string) => KitRecord | null,
  preferredId?: string,
) {
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new RangeError('Invalid record limit');
  const records: KitRecord[] = [];
  const candidates = ids.sort().slice(0, limit);
  if (preferredId && limit > 0 && ids.length > limit) {
    // Never send user input to the file reader. Only promote an enumerated ID.
    const folded = preferredId.toLowerCase();
    const exact = ids.indexOf(preferredId);
    const index =
      exact >= 0 ? exact : ids.findIndex((id) => id.toLowerCase() === folded);
    if (index >= limit) candidates[limit - 1] = ids[index];
  }
  for (const id of candidates) {
    const record = read(id);
    if (record) records.push(record);
  }
  return { records, examined: candidates.length, hasMore: ids.length > limit };
}
