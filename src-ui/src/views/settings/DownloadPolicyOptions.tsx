import {
  UPDATE_DOWNLOAD_POLICIES,
  type UpdateDownloadPolicy,
} from '@kontourai/station-contracts/system-status';

const policyLabels: Record<UpdateDownloadPolicy, string> = {
  never: 'Never',
  'after-24h': 'After 24 hours',
  immediately: 'Immediately',
};

/**
 * The policy choices in their contract order. `labels` renames a choice for a
 * field whose own label already carries the verb ("Download updates:
 * Automatically").
 */
export function DownloadPolicyOptions({
  labels,
}: {
  labels?: Partial<Record<UpdateDownloadPolicy, string>>;
} = {}) {
  return UPDATE_DOWNLOAD_POLICIES.map((policy) => (
    <option key={policy} value={policy}>
      {labels?.[policy] ?? policyLabels[policy]}
    </option>
  ));
}
