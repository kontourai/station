import { projectIdentityReadFailure } from '@kontourai/station-sdk';
import { Button } from '../Button';
import { InlineLink } from '../InlineLink';
import { ErrorState } from '../state';

const PORTABLE_IDENTITY_NOTICE =
  'Checking this Project\u2019s portable identity\u2026';
const PORTABLE_IDENTITY_MISSING_NOTICE =
  'This Project has no portable identity, so it can\u2019t be placed on a paired Station.';
const PORTABLE_IDENTITY_SETUP_GUIDANCE =
  'Run `station projects prepare-identity <slug>` on this Station, then retry.';
const PORTABLE_RESOURCE_MISSING_NOTICE =
  'This Project\u2019s portable identity declares no executable resource to place.';
const PORTABLE_IDENTITY_DENIED_NOTICE =
  'This Station refused to share this Project\u2019s placement details.';
const PORTABLE_IDENTITY_DENIED_GUIDANCE =
  'Nothing was sent. Check access and retry.';
const PORTABLE_IDENTITY_UNAVAILABLE_NOTICE =
  "Couldn't load this Project's placement details.";
const PORTABLE_IDENTITY_UNAVAILABLE_GUIDANCE =
  'Nothing was sent. Retry when ready.';
const PORTABLE_IDENTITY_STALE_INCARNATION_NOTICE =
  'This Project changed since its placement details loaded. Nothing was sent; retry.';
/**
 * Placement-surface view of the SDK's discriminated identity-read outcome
 * (#480 review). Only the SDK's `not-prepared` — a 404 carrying the
 * `project_identity_not_prepared` wire code, i.e. the server found the
 * Project and holds no identity record — is a VERIFIED missing identity
 * with prepare guidance. An unverified 404 (old server, proxy, removed
 * Project), a denial, and every other failure refuse visibly with retry
 * and never invent absence or readiness. Branches on transport status +
 * machine code, never on message text.
 */
type ProjectIdentityFailureKind = 'missing' | 'denied' | 'unavailable';

function projectIdentityFailureKind(
  error: unknown,
): ProjectIdentityFailureKind {
  const failure = projectIdentityReadFailure(error);
  if (failure === 'not-prepared') return 'missing';
  if (failure === 'denied') return 'denied';
  return 'unavailable';
}

export function PortableProjectNotices({
  pending,
  failed,
  error,
  mismatch,
  missingResource,
  setupSlug,
  retry,
}: {
  pending: boolean;
  failed: boolean;
  error: unknown;
  mismatch: boolean;
  missingResource: boolean;
  setupSlug?: string;
  retry: () => void;
}) {
  if (pending)
    return (
      <p className="delegation-launcher__hint" role="status">
        {PORTABLE_IDENTITY_NOTICE}
      </p>
    );
  if (!failed && !mismatch && !missingResource) return null;
  const setup = setupSlug ? (
    <InlineLink
      external
      to={`/projects/${encodeURIComponent(setupSlug)}/settings?section=task-connections`}
    >
      Set up this Project for remote tasks
    </InlineLink>
  ) : (
    PORTABLE_IDENTITY_SETUP_GUIDANCE
  );
  const notices = {
    missing: [PORTABLE_IDENTITY_MISSING_NOTICE, setup],
    denied: [
      PORTABLE_IDENTITY_DENIED_NOTICE,
      PORTABLE_IDENTITY_DENIED_GUIDANCE,
    ],
    unavailable: [
      PORTABLE_IDENTITY_UNAVAILABLE_NOTICE,
      PORTABLE_IDENTITY_UNAVAILABLE_GUIDANCE,
    ],
    mismatch: [PORTABLE_IDENTITY_STALE_INCARNATION_NOTICE, undefined],
    resource: [
      PORTABLE_RESOURCE_MISSING_NOTICE,
      setupSlug
        ? setup
        : 'Choose a repository with `station projects execution-root` and retry.',
    ],
  } as const;
  const reason = failed
    ? projectIdentityFailureKind(error)
    : mismatch
      ? 'mismatch'
      : 'resource';
  const [title, description] = notices[reason];
  return (
    <ErrorState
      variant="compact"
      title={title}
      description={description}
      action={
        reason !== 'resource' && (
          <Button onClick={retry}>Retry Project identity</Button>
        )
      }
    />
  );
}
