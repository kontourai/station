import type {
  ProjectAccessRefusalDetails,
  ProjectSharingEnablement,
} from '@kontourai/station-contracts/project-membership';

type Fix =
  | 'station-people'
  | 'project-people'
  | 'retry'
  | { signInUrl: string };
type Availability =
  | { kind: 'hidden' | 'enabled' }
  | { kind: 'disabled'; reason: string; fix?: Fix };

export function shareAvailability({
  pending,
  enablement,
  enablementStatus,
  access,
  publication,
}: {
  pending: boolean;
  enablement?: ProjectSharingEnablement;
  enablementStatus?: number;
  access?: ProjectAccessRefusalDetails;
  publication: 'loaded' | 'missing' | 'unavailable';
}): Availability {
  if (access?.canEnable === false) return { kind: 'hidden' };
  if (pending) return { kind: 'disabled', reason: 'Checking sharing…' };
  if (enablementStatus === 404)
    return {
      kind: 'disabled',
      reason: "This Station can't share Tasks. Update Station to share them.",
    };
  if (enablement?.enable === 'unavailable')
    return {
      kind: 'disabled',
      reason: 'Sharing needs people added to this Station first.',
      fix: 'station-people',
    };
  if (access?.sharing === 'off') {
    if (enablement?.enable === 'operator-sign-in') {
      const { signInUrl } = enablement;
      const valid =
        URL.canParse(signInUrl) &&
        ['http:', 'https:'].includes(new URL(signInUrl).protocol);
      return {
        kind: 'disabled',
        reason: 'Sign in as the Station owner to share this project.',
        ...(valid ? { fix: { signInUrl } } : {}),
      };
    }
    if (enablement?.enable === 'operator-passkey')
      return {
        kind: 'disabled',
        reason: 'Confirm with your passkey to share this project.',
        fix: 'project-people',
      };
    if (enablement?.enable === 'direct')
      return {
        kind: 'disabled',
        reason: 'Share this project first to share its Tasks.',
        fix: 'project-people',
      };
  }
  if (publication === 'missing' && enablement)
    return { kind: 'disabled', reason: "This Task can't be shared." };
  if (publication === 'loaded') return { kind: 'enabled' };
  return {
    kind: 'disabled',
    reason: "Station couldn't check sharing.",
    fix: 'retry',
  };
}
