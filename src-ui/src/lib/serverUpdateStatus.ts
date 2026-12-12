// Shared by launch checks and the sidebar. Keep these facts independent of
// the Settings components so opening Home does not load the update panel.
import type {
  ServiceUpdateProgress,
  SystemIdentityResponse,
} from '@kontourai/station-contracts/system-status';
import type { CoreUpdateStatus } from '@kontourai/station-sdk';

/** A prebuilt release archive, run by the service launcher or not (#2675). */
export function isArchiveInstall(status: CoreUpdateStatus): boolean {
  return (
    status.installKind === 'archive' || status.installKind === 'archive-service'
  );
}

/**
 * True only when the check response carries the answering server's identity
 * AND it is the same identity this view correlated (plan apply-gating rule).
 * Older servers that cannot state an identity keep their comparison facts but
 * never earn a new apply offer from uncorrelated metadata.
 */
export function serverIdentityMatchesView(
  status: CoreUpdateStatus,
  viewIdentity: SystemIdentityResponse | null | undefined,
): boolean {
  const answered = status.serverIdentity;
  if (!answered) return false;
  if (!viewIdentity) return false;
  return (
    answered.instanceId === viewIdentity.instanceId &&
    answered.bootId === viewIdentity.bootId &&
    answered.sha === viewIdentity.sha
  );
}

export const SERVICE_UPDATE_IN_FLIGHT: ReadonlySet<
  ServiceUpdateProgress['state']
> = new Set(['queued', 'staging', 'updating']);
