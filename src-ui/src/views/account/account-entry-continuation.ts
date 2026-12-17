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

export function readAccountEntryContinuation() {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const query = new URLSearchParams(window.location.search);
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
  const destination = memberLink ? sharedWorkDestination(fragment) : undefined;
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
  } else if (provided !== null || memberLink) {
    // Explicit member links and invalid invitations both supersede a pending invite.
    try {
      sessionStorage.removeItem(INVITATION_STATE_KEY);
    } catch {
      /* There is no invitation in this page's state. */
    }
  } else {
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
  if (provided || candidate || authenticationError || invalidDiscussion)
    window.history.replaceState(
      null,
      '',
      window.location.pathname + (query.toString() ? `?${query}` : ''),
    );
  return {
    ...(invitation && shareId ? { invitationShareId: shareId } : {}),
    ...(destination ? { destination } : {}),
    ...(invalidDiscussion ? { invalidDiscussion: true } : {}),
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
