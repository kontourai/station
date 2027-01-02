export const INVITATION_STATE_KEY = 'station-pending-project-invitation';
export interface SharedWorkDestination {
  projectId: string;
  shareId?: string;
  discussion?: string;
  accepted?: string;
}

function boundedId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
    ? value
    : undefined;
}

export function sharedWorkDestination(
  fragment: URLSearchParams,
): SharedWorkDestination | undefined {
  const projectId = boundedId(fragment.get('project'));
  const shareId = boundedId(fragment.get('share'));
  const discussion = fragment.get('discussion');
  // A discussion link carries exactly project, share and discussion, so it
  // never combines with an accepted-answer link.
  if (
    discussion !== null &&
    (!shareId || fragment.size !== 3 || !/^[0-9a-f]{64}$/.test(discussion))
  )
    return undefined;
  const accepted = fragment.get('accepted');
  if (
    !projectId ||
    fragment.getAll('project').length !== 1 ||
    (accepted !== null &&
      (!shareId ||
        !/^[0-9a-f]{64}$/.test(accepted) ||
        fragment.getAll('accepted').length !== 1)) ||
    (fragment.has('share') &&
      (!shareId || fragment.getAll('share').length !== 1))
  )
    return undefined;
  return {
    projectId,
    shareId,
    ...(discussion ? { discussion } : {}),
    ...(accepted ? { accepted } : {}),
  };
}

export function sharedWorkPath(destination?: SharedWorkDestination) {
  const fragment = new URLSearchParams();
  if (destination) fragment.set('project', destination.projectId);
  if (destination?.shareId) fragment.set('share', destination.shareId);
  if (destination?.shareId && destination.discussion)
    fragment.set('discussion', destination.discussion);
  if (destination?.accepted && destination.shareId)
    fragment.set('accepted', destination.accepted);
  return `/account${fragment.size ? `#${fragment}` : ''}`;
}

export function rememberSharedWork(destination?: SharedWorkDestination) {
  window.history.replaceState(
    window.history.state,
    '',
    sharedWorkPath(destination),
  );
}

const SIGN_IN_DESTINATION = 'station-sign-in-destination';
const RETURN_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RETURN_LIFETIME = 10 * 60_000;

export function saveSignInDestination(
  marker: unknown,
  destination?: SharedWorkDestination,
) {
  try {
    sessionStorage.removeItem(SIGN_IN_DESTINATION);
    if (typeof marker !== 'string' || !RETURN_ID.test(marker)) return;
    sessionStorage.setItem(
      SIGN_IN_DESTINATION,
      JSON.stringify({
        marker,
        path: sharedWorkPath(destination),
        started: Date.now(),
      }),
    );
  } catch {
    // Sign-in still works when the tab cannot remember the selection.
  }
}

// Consume on any account visit. A new link, reset or unrelated login wins.
function takeSignInDestination(query: URLSearchParams): {
  destination?: SharedWorkDestination;
  lost?: boolean;
} {
  const lost = { lost: true };
  try {
    const raw = sessionStorage.getItem(SIGN_IN_DESTINATION);
    if (raw === null) return query.has('signInReturn') ? lost : {};
    sessionStorage.removeItem(SIGN_IN_DESTINATION);
    if (raw.length > 8192) return lost;
    const stored = JSON.parse(raw);
    // An ordinary sign-in has no saved work to reopen, even if abandoned.
    if (stored?.path === '/account') return {};
    const [marker, duplicate] = query.getAll('signInReturn');
    if (
      !marker ||
      duplicate !== undefined ||
      !RETURN_ID.test(marker) ||
      window.location.pathname !== '/account' ||
      window.location.hash
    )
      return lost;
    if (
      stored?.marker !== marker ||
      typeof stored.started !== 'number' ||
      typeof stored.path !== 'string'
    )
      return lost;
    const age = Date.now() - stored.started;
    if (!Number.isFinite(age) || age < 0 || age >= RETURN_LIFETIME) return lost;
    if (!stored.path.startsWith('/account#')) return lost;
    const destination = sharedWorkDestination(
      new URLSearchParams(stored.path.slice('/account#'.length)),
    );
    if (destination && sharedWorkPath(destination) === stored.path)
      return { destination };
  } catch {
    // Storage can be disabled even for an ordinary account visit.
    if (!query.has('signInReturn')) return {};
  }
  return lost;
}

export function readAccountEntryContinuation() {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const query = new URLSearchParams(window.location.search);
  const { destination: returned, lost } = takeSignInDestination(query);
  const hasReturn = query.has('signInReturn');
  query.delete('signInReturn');
  const authenticationError =
    window.location.pathname === '/account' && query.has('error');
  if (authenticationError) {
    query.delete('error');
    query.delete('error_description');
    query.delete('error_uri');
  }
  const discussionLink =
    window.location.pathname === '/account' && fragment.has('discussion');
  const provided = discussionLink ? null : fragment.get('invitation');
  const memberLink =
    provided === null &&
    window.location.pathname === '/account' &&
    (fragment.has('project') ||
      fragment.has('share') ||
      fragment.has('accepted') ||
      discussionLink);
  const destination = memberLink ? sharedWorkDestination(fragment) : returned;
  let invitation: string | undefined;
  let shareId = boundedId(fragment.get('share'));
  if (provided && /^[A-Za-z0-9_-]{43}$/.test(provided)) {
    invitation = provided;
    try {
      sessionStorage.setItem(
        INVITATION_STATE_KEY,
        JSON.stringify({
          token: provided,
          shareId,
          until: Date.now() + 3600_000,
        }),
      );
    } catch {
      /* The open page still carries this in memory. */
    }
  } else if (provided !== null || memberLink || returned) {
    // Explicit member links and invalid invitations both supersede a pending invite.
    try {
      sessionStorage.removeItem(INVITATION_STATE_KEY);
    } catch {
      /* There is no invitation in this page's state. */
    }
  } else if (!hasReturn) {
    // A member callback must never claim an unrelated pending invitation.
    try {
      const stored = JSON.parse(
        sessionStorage.getItem(INVITATION_STATE_KEY) ?? 'null',
      ) as unknown;
      if (
        stored &&
        typeof stored === 'object' &&
        'token' in stored &&
        'until' in stored &&
        typeof stored.token === 'string' &&
        /^[A-Za-z0-9_-]{43}$/.test(stored.token) &&
        typeof stored.until === 'number' &&
        stored.until > Date.now()
      ) {
        invitation = stored.token;
        shareId = boundedId('shareId' in stored ? stored.shareId : undefined);
      } else sessionStorage.removeItem(INVITATION_STATE_KEY);
    } catch {
      /* Local continuation state is not authority. */
    }
  }
  const candidate =
    window.location.pathname === '/account/reset'
      ? fragment.get('token')
      : undefined;
  const resetToken =
    candidate && /^[A-Za-z0-9_-]{16,256}$/.test(candidate)
      ? candidate
      : undefined;
  const invalidDiscussion = discussionLink && !destination;
  if (hasReturn && destination) rememberSharedWork(destination);
  else if (
    provided ||
    candidate ||
    hasReturn ||
    authenticationError ||
    invalidDiscussion
  )
    window.history.replaceState(
      null,
      '',
      window.location.pathname + (query.toString() ? `?${query}` : ''),
    );
  return {
    ...(invitation && shareId ? { invitationShareId: shareId } : {}),
    ...(destination ? { destination } : {}),
    ...(invalidDiscussion ? { invalidDiscussion: true } : {}),
    ...(lost &&
    window.location.pathname === '/account' &&
    !memberLink &&
    provided === null &&
    !invitation
      ? { lostSignInLink: true }
      : {}),
    invitation,
    resetToken,
    ...(authenticationError ? { authenticationError: true } : {}),
    ...(provided !== null && !invitation ? { invalidInvitation: true } : {}),
  };
}

/** An older acceptance must not erase a newer link received while it was pending. */
export function clearAccountEntryContinuation(invitation: string): void {
  try {
    const stored = JSON.parse(
      sessionStorage.getItem(INVITATION_STATE_KEY) ?? 'null',
    ) as unknown;
    if (
      stored &&
      typeof stored === 'object' &&
      'token' in stored &&
      stored.token === invitation
    )
      sessionStorage.removeItem(INVITATION_STATE_KEY);
  } catch {
    /* Page-local continuation state is not authority. */
  }
}
