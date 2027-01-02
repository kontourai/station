import {
  getAccountAuthentication,
  getProjectInvitationPreview,
  runAccountOperation,
} from '@kontourai/station-sdk/account-authentication';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { CheckGlyph, LockGlyph, TimeGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { PageFrame } from '../../components/page-frame';
import { InvitationAccess } from '../../components/people/InvitationAccess';
import { ROLE_NAMES } from '../../components/people/projectRoles';
import { ErrorState, LastingState, SkeletonList } from '../../components/state';
import { navigationStore } from '../../contexts/navigation-store';
import { clearTranscriptWindowCache } from '../../hooks/orchestration/transcriptWindowCache';
import { announceAccountChange } from '../../lib/accountChange';
import { clearOfflineReading } from '../../lib/offlineReadingShelf';
import { errorText, userFacingErrorMessage } from '../../utils/errorText';
import { formatDateTime } from '../../utils/relativeTime';
import { StationUiError } from '../../utils/StationUiError';
import {
  clearAccountEntryContinuation,
  readAccountEntryContinuation,
  rememberSharedWork,
  type SharedWorkDestination,
  saveSignInDestination,
  sharedWorkDestination,
} from './account-entry-continuation';
import {
  checkAccountSession,
  useAccountCheckWaiting,
} from './account-session-check';
import './account-entry.css';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { AccountSignInChoices } from './AccountSignInChoices';
import { MemberPasskeys } from './MemberPasskeys';
import {
  passkeyFailureMessage,
  passkeysSupported,
  runPasskeyCeremony,
} from './member-passkeys';

// Read once so React StrictMode cannot consume the URL proof twice.
const browserFlow = readAccountEntryContinuation();
const loadGuestDeviceOnboarding = () =>
  import('./GuestDeviceOnboarding').then(({ GuestDeviceOnboarding }) => ({
    default: GuestDeviceOnboarding,
  }));

/** The lazy entry owns a fresh, non-persisted cache and no operator query callbacks. */
export function AccountEntryPage({ apiBase }: { apiBase: string }) {
  const [client] = useState(() => new QueryClient());
  const [entry, setEntry] = useState({ flow: browserFlow, generation: 0 });
  useEffect(() => {
    const receive = (event?: HashChangeEvent) => {
      if (event?.newURL && event.newURL !== window.location.href) return;
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      const previous = event?.oldURL
        ? sharedWorkDestination(
            new URLSearchParams(new URL(event.oldURL).hash.slice(1)),
          )
        : undefined;
      const memberLink =
        window.location.pathname === '/account' &&
        (fragment.has('discussion') ||
          (!fragment.has('invitation') &&
            (fragment.has('project') ||
              fragment.has('share') ||
              fragment.has('accepted') ||
              (previous && !window.location.hash))));
      if (!memberLink && !fragment.has('invitation') && !fragment.has('token'))
        return;
      const flow = readAccountEntryContinuation();
      const open = () =>
        setEntry((current) => ({ flow, generation: current.generation + 1 }));
      if (!memberLink) return open();
      const from = event ? previous : browserFlow.destination;
      if (
        from &&
        from.projectId === flow.destination?.projectId &&
        from.shareId === flow.destination.shareId &&
        from.discussion === flow.destination.discussion &&
        from.accepted === flow.destination.accepted
      )
        return;
      // The browser has already changed its fragment. Keep the old Task in
      // the address bar until the author agrees to leave their unsent reply.
      if (from) rememberSharedWork(from);
      navigationStore.runNavigationGuards(() => {
        rememberSharedWork(flow.destination);
        open();
      });
    };
    window.addEventListener('hashchange', receive);
    receive();
    return () => window.removeEventListener('hashchange', receive);
  }, []);
  useEffect(() => () => client.clear(), [client]);
  return (
    <QueryClientProvider client={client}>
      <AccountEntryView
        key={entry.generation}
        apiBase={apiBase}
        initialFlow={entry.flow}
      />
    </QueryClientProvider>
  );
}

/** Account entry never mounts personal connections or persisted Project caches. */
export function AccountEntryView({
  apiBase,
  initialFlow = browserFlow,
}: {
  apiBase: string;
  initialFlow?: {
    invitation?: string;
    invitationShareId?: string;
    destination?: SharedWorkDestination;
    resetToken?: string;
    authenticationError?: boolean;
    invalidInvitation?: boolean;
    invalidDiscussion?: boolean;
    lostSignInLink?: boolean;
  };
}) {
  const client = useQueryClient();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [invitation, setInvitation] = useState(initialFlow.invitation);
  const [invalidInvitation, setInvalidInvitation] = useState(
    initialFlow.invalidInvitation,
  );
  const [mode, setMode] = useState<
    'sign-in' | 'register' | 'recover' | 'reset'
  >(initialFlow.resetToken ? 'reset' : 'sign-in');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(
    initialFlow.invalidDiscussion
      ? 'This discussion is unavailable.'
      : undefined,
  );
  const [error, setError] = useState<string | undefined>(
    initialFlow.authenticationError
      ? 'Sign-in could not be completed. Try again, or contact this Station’s operator.'
      : undefined,
  );
  const [destination, setDestination] = useState(initialFlow.destination);
  const [joined, setJoined] = useState(false);
  const entryId = useId();
  const descriptor = useQuery({
    queryKey: ['account', apiBase, 'provider'],
    queryFn: () => getAccountAuthentication(apiBase),
    retry: false,
    gcTime: 0,
  });
  const session = useQuery({
    queryKey: ['account', apiBase, 'session'],
    queryFn: ({ signal }) => checkAccountSession(apiBase, signal),
    enabled: descriptor.isSuccess,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
  const checkWaiting = useAccountCheckWaiting();
  // A workspace waiting for this sign-in on another tab can return at once,
  // and one opened for somebody else must not stay on screen.
  const signedInAs = session.data?.principal.id;
  useEffect(() => {
    if (signedInAs) announceAccountChange();
  }, [signedInAs]);
  const preview = useQuery({
    queryKey: ['account', apiBase, 'invitation', entryId],
    queryFn: () => getProjectInvitationPreview(apiBase, invitation!),
    enabled: descriptor.isSuccess && !!invitation && mode !== 'reset',
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const invitationView = preview.isSuccess ? preview.data : undefined;
  const projectGone =
    preview.error instanceof StationHttpError &&
    preview.error.code === 'project_access_project_gone';
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: (input: {
      path: string;
      body: Record<string, unknown>;
      invitation?: string;
    }) =>
      runAccountOperation(apiBase, input.path, input.body, input.invitation),
  });
  const passkey = useMutation({ gcTime: 0, mutationFn: runPasskeyCeremony });
  const busy = mutation.isPending || passkey.isPending;
  const login = descriptor.data?.login;
  const requiredEmail = invitationView?.recipientEmail;
  const needsVerifiedEmail =
    !!requiredEmail && login?.kind === 'username-password';
  const availableProviders = descriptor.data?.externalLogins?.filter(
    (provider) => provider.available !== false,
  );
  const preferExternal =
    needsVerifiedEmail && mode === 'sign-in' && !!availableProviders?.length;
  const wrongAccount =
    requiredEmail &&
    session.data &&
    !session.data.contacts.some(
      ({ kind, value }) =>
        kind === 'email' &&
        value.trim().toLowerCase() === requiredEmail.trim().toLowerCase(),
    );
  const createAndSignIn = !!invitation && login?.kind === 'username-password';
  const endpoint = (operation: string) =>
    descriptor.data?.endpoints.find(
      (candidate) =>
        candidate.operation === operation && candidate.methods.includes('POST'),
    )?.path;
  const passkeyPath = (operation: string) =>
    passkeysSupported() ? endpoint(operation) : undefined;

  function clearPassword() {
    setPassword('');
    setShowPassword(false);
  }

  async function passkeyEntry(kind: 'sign-in' | 'register' | 'recover') {
    clearPassword();
    setError(undefined);
    setNotice(undefined);
    try {
      if (kind === 'sign-in') {
        await passkey.mutateAsync({
          apiBase,
          path: passkeyPath('passkey-sign-in')!,
          kind: 'authenticate',
        });
      } else if (kind === 'register') {
        if (!invitation)
          throw new StationUiError(
            'Open your Project invitation to create an account.',
          );
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(email))
          throw new StationUiError(
            'Choose a username: 3 to 32 letters, digits, dots, dashes or underscores.',
          );
        await passkey.mutateAsync({
          apiBase,
          path: passkeyPath('passkey-register')!,
          kind: 'register',
          options: { username: email },
          invitation,
        });
        // Signed in already; signing out later returns to sign-in, not here.
        setMode('sign-in');
      } else {
        const token = initialFlow.resetToken;
        if (!token)
          throw new StationUiError(
            'Open the recovery link from the operator again.',
          );
        await passkey.mutateAsync({
          apiBase,
          path: passkeyPath('passkey-recover')!,
          kind: 'register',
          options: { token },
          verify: { token },
        });
        setMode('sign-in');
        setNotice('Passkey added. You are signed in.');
      }
      await client.resetQueries({ queryKey: ['account', apiBase, 'session'] });
    } catch (cause) {
      setError(passkeyFailureMessage(cause) ?? userFacingErrorMessage(cause));
    } finally {
      passkey.reset();
    }
  }
  function changeMode(next: typeof mode) {
    setMode(next);
    clearPassword();
    setError(undefined);
    setNotice(undefined);
  }

  async function externalSignIn(path: string) {
    clearPassword();
    setError(undefined);
    try {
      const result = await mutation.mutateAsync({
        path,
        body: {},
        ...(invitation ? { invitation } : {}),
      });
      if (
        !result ||
        typeof result !== 'object' ||
        !('url' in result) ||
        typeof result.url !== 'string'
      )
        throw new StationUiError(
          'The sign-in provider did not return a login destination.',
        );
      const url = new URL(result.url);
      if (
        url.protocol !== 'https:' &&
        !(
          url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        )
      )
        throw new StationUiError(
          'The sign-in provider returned an unsupported destination.',
        );
      if (!active.current) return;
      saveSignInDestination(
        'signInReturn' in result ? result.signInReturn : undefined,
        destination,
      );
      window.location.assign(url.href);
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    } finally {
      mutation.reset();
    }
  }

  async function submit() {
    setShowPassword(false);
    setError(undefined);
    setNotice(undefined);
    try {
      if (mode === 'reset') {
        const path = endpoint('complete-recovery');
        if (!path || !initialFlow.resetToken)
          throw new StationUiError(
            'Open the password reset link from your email to continue.',
          );
        await mutation.mutateAsync({
          path,
          body: { token: initialFlow.resetToken, newPassword: password },
        });
        setNotice('Password updated. Sign in with your new password.');
        setMode('sign-in');
      } else if (mode === 'recover') {
        const path = endpoint('request-recovery');
        if (!path)
          throw new StationUiError(
            'Contact this Station’s operator for account recovery.',
          );
        await mutation.mutateAsync({ path, body: { email } });
        setNotice(
          'If this account exists, check your email for a password reset link.',
        );
      } else {
        if (
          login?.kind !== 'email-password' &&
          login?.kind !== 'username-password'
        )
          throw new StationUiError(
            'Use this Station’s configured sign-in method.',
          );
        const path = mode === 'register' ? login.signUpPath : login.signInPath;
        if (
          !path ||
          (mode === 'register' && (!invitation || needsVerifiedEmail))
        )
          throw new StationUiError(
            'Open your Project invitation to create an account.',
          );
        await mutation.mutateAsync({
          path,
          body: {
            ...(login.kind === 'username-password'
              ? { username: email }
              : { email }),
            password,
            ...(mode === 'register' &&
            (login.kind === 'email-password' || name.trim())
              ? { name }
              : {}),
          },
          ...(mode === 'register' ? { invitation } : {}),
        });
        if (mode === 'register') {
          setNotice(
            login.kind === 'username-password'
              ? 'Account created. Sign in to accept your invitation.'
              : 'Check your email to verify your account, then sign in here.',
          );
          setMode('sign-in');
          if (createAndSignIn) {
            await mutation.mutateAsync({
              path: login.signInPath,
              body: { username: email, password },
            });
            setNotice(undefined);
          }
        }
      }
      await client.resetQueries({ queryKey: ['account', apiBase, 'session'] });
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    } finally {
      setPassword('');
      mutation.reset();
    }
  }
  function openSharedProjects() {
    if (busy) return;
    // A used link cannot prove who joined. Forget just this invitation and
    // ask the current account for its own catalogue, with no Task selected.
    if (invitation) clearAccountEntryContinuation(invitation);
    setInvalidInvitation(false);
    rememberSharedWork();
    setDestination(undefined);
    setInvitation(undefined);
    setEmail('');
    setName('');
    changeMode('sign-in');
    void client.resetQueries({ queryKey: ['account', apiBase, 'session'] });
  }

  async function join() {
    if (!invitation) return;
    setError(undefined);
    try {
      const result = await mutation.mutateAsync({
        path: '/accept-invitation',
        body: { token: invitation },
      });
      if (
        !result ||
        typeof result !== 'object' ||
        !('grantsDeviceAccess' in result) ||
        result.grantsDeviceAccess !== false
      )
        throw new StationUiError('Station did not confirm Project membership.');
      if (!active.current) return;
      if (
        'scope' in result &&
        result.scope &&
        typeof result.scope === 'object' &&
        'localProjectId' in result.scope &&
        typeof result.scope.localProjectId === 'string'
      ) {
        const work = {
          projectId: result.scope.localProjectId,
          shareId: initialFlow.invitationShareId,
        };
        setDestination(work);
        rememberSharedWork(work);
      }
      setJoined(true);
      setInvitation(undefined);
      clearAccountEntryContinuation(invitation);
    } catch (cause) {
      if (!active.current) return;
      if (
        cause instanceof StationHttpError &&
        (cause.code === 'project_access_invitation_invalid' ||
          cause.code === 'project_access_project_gone')
      ) {
        const latest = await preview.refetch();
        if (!active.current || latest.isError) return;
      }
      setError(
        cause instanceof StationHttpError &&
          cause.code === 'project_access_invitation_invalid'
          ? 'This invitation no longer works. Ask for a new one.'
          : userFacingErrorMessage(cause),
      );
    } finally {
      mutation.reset();
    }
  }
  async function signOut() {
    const path = endpoint('logout');
    if (!path) return;
    clearPassword();
    setError(undefined);
    try {
      await clearOfflineReading();
      clearTranscriptWindowCache();
      try {
        await mutation.mutateAsync({ path, body: {} });
      } finally {
        // Even without an answer it may have happened. Other tabs ask.
        announceAccountChange();
      }
      // Signed out: a definite "no person", so this device's own appearance
      // replaces the account's cached one (lib/appearance-cache.ts).
      deviceSettingsStore.releaseBootAppearance();
      await client.resetQueries({ queryKey: ['account', apiBase, 'session'] });
      setJoined(false);
      setDestination(undefined);
      rememberSharedWork();
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    } finally {
      mutation.reset();
    }
  }

  const externalChoices =
    mode === 'sign-in' || mode === 'register'
      ? descriptor.data?.externalLogins?.map((provider) => (
          <Button
            key={provider.id}
            variant={
              preferExternal &&
              availableProviders?.length === 1 &&
              provider.available !== false
                ? 'primary'
                : undefined
            }
            disabled={busy || provider.available === false}
            onClick={() => void externalSignIn(provider.startPath)}
          >
            {provider.available === false
              ? `${provider.displayName} is unavailable`
              : `Continue with ${provider.displayName}`}
          </Button>
        ))
      : undefined;

  const passkeyPanel =
    session.data && endpoint('passkey-list') ? (
      <MemberPasskeys
        key={`${apiBase}:${session.data.principal.id}:passkeys`}
        apiBase={apiBase}
        principalId={session.data.principal.id}
        paths={{
          list: endpoint('passkey-list')!,
          add: endpoint('passkey-add'),
          remove: endpoint('passkey-remove'),
        }}
      />
    ) : undefined;
  const passkeyMode =
    mode === 'sign-in' && passkeyPath('passkey-sign-in')
      ? 'sign-in'
      : mode === 'register' &&
          invitation &&
          !needsVerifiedEmail &&
          passkeyPath('passkey-register')
        ? 'register'
        : mode === 'reset' && passkeyPath('passkey-recover')
          ? 'recover'
          : undefined;
  const passkeyLabels = {
    'sign-in': 'Sign in with a passkey',
    register: 'Create account with a passkey',
    recover: 'Add a passkey instead',
  };

  const { origin } = new URL(apiBase);
  const stationName = session.data?.stationName;
  const stationAddress = (
    <span className="account-entry__address">
      Station address <bdi>{origin}</bdi>
    </span>
  );
  const signOutButton = endpoint('logout') && (
    <Button variant="ghost" disabled={busy} onClick={() => void signOut()}>
      Sign out
    </Button>
  );
  const accountControls = (
    <>
      {passkeyPanel}
      {signOutButton && (
        <div className="account-entry__actions">{signOutButton}</div>
      )}
    </>
  );
  // The joined shared-Project home (project detail plus People and
  // access) renders inside this same card: give it desktop width while the
  // sign-in, invitation-accept, and recovery flows keep the compact form.
  const guestHome =
    !!session.data &&
    !invalidInvitation &&
    (joined || (mode !== 'reset' && !invitation));
  const sharedTask = guestHome && destination?.shareId;
  function pageTitle() {
    if (invalidInvitation) return 'Project invitation';
    if (sharedTask) return 'Shared Task';
    if (joined) return 'You joined the Project';
    if (mode === 'reset')
      return endpoint('passkey-recover')
        ? 'Recover your account'
        : 'Choose a new password';
    if (invitation)
      return invitationView
        ? `Join ${invitationView.projectName}`
        : 'Project invitation';
    return session.data ? 'Projects shared with you' : 'Sign in to Station';
  }

  return (
    <main className="account-entry">
      <div
        className={
          guestHome
            ? 'account-entry__card account-entry__card--wide'
            : 'account-entry__card'
        }
      >
        <PageFrame
          routeIdentity="account-entry"
          spec={{
            eyebrow: guestHome
              ? 'Station'
              : (descriptor.data?.displayName ?? 'Station'),
            title: pageTitle(),
            // Who is signed in knows it by the name its owner gave it. Where
            // the page has an Account section, the address is said there only.
            subtitle: stationName ? (
              <>
                On <bdi>{stationName}</bdi>
              </>
            ) : guestHome && destination?.projectId ? undefined : (
              stationAddress
            ),
            width: 'narrow',
            body: 'flow',
            className: guestHome
              ? 'page-frame--mobile-inline-actions'
              : undefined,
          }}
        >
          {initialFlow.lostSignInLink && !destination && (
            <LastingState>
              <p role="status">Open the link you were sent again.</p>
            </LastingState>
          )}
          {invitationView && invitation && mode !== 'reset' && (
            <div className="account-entry__invitation">
              <p>
                {invitationView.inviterName} invited you as a{' '}
                <strong>{ROLE_NAMES[invitationView.role]}</strong>.
              </p>
              <InvitationAccess role={invitationView.role} />
              <p className="account-entry__expiry">
                <TimeGlyph /> Expires{' '}
                <time dateTime={invitationView.expiresAt}>
                  {formatDateTime(invitationView.expiresAt)}
                </time>
              </p>
              {requiredEmail && (
                <p>
                  {wrongAccount
                    ? 'Switch to an account verified for '
                    : 'Use an account verified for '}
                  <strong>
                    <bdi>{requiredEmail}</bdi>
                  </strong>
                </p>
              )}
            </div>
          )}
          {descriptor.isPending ? (
            <SkeletonList count={2} />
          ) : descriptor.isError ? (
            <ErrorState
              className="account-entry__recovery"
              variant="compact"
              title="Sign-in is unavailable"
              description="Couldn't load this Station's account service. Contact its operator or try again."
              action={
                <Button onClick={() => void descriptor.refetch()}>Retry</Button>
              }
            />
          ) : invitation && mode !== 'reset' && preview.isPending ? (
            <SkeletonList count={2} label="Checking invitation" />
          ) : invalidInvitation ||
            (invitation && mode !== 'reset' && preview.isError) ? (
            <ErrorState
              className="account-entry__recovery"
              variant="compact"
              title={
                projectGone
                  ? 'This Project no longer exists'
                  : 'Invitation unavailable'
              }
              description={
                projectGone
                  ? 'It was deleted after you were invited. Ask the person who sent you the link.'
                  : 'If you already joined, open Shared Projects. Otherwise, ask the sender for a new link.'
              }
              action={
                <div className="account-entry__actions">
                  {invitation && !projectGone && (
                    <Button
                      variant="ghost"
                      tone="link"
                      disabled={busy}
                      onClick={() => void preview.refetch()}
                    >
                      Retry
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    aria-label="Open shared Projects"
                    disabled={busy}
                    onClick={openSharedProjects}
                  >
                    Shared Projects
                  </Button>
                </div>
              }
            />
          ) : session.isPending ? (
            <SkeletonList count={1} />
          ) : session.isError ? (
            <ErrorState
              title="Could not verify your account"
              description={errorText(session.error)}
              action={
                <Button onClick={() => void session.refetch()}>Retry</Button>
              }
            />
          ) : session.data && mode !== 'reset' ? (
            <>
              {(invitation || !destination?.projectId) && (
                <div className="account-entry__identity">
                  <p>
                    Signed in as{' '}
                    <strong>
                      <bdi>{session.data.principal.display}</bdi>
                    </strong>
                  </p>
                  {session.data.contacts.map((contact) => (
                    <p key={contact.value}>{contact.value}</p>
                  ))}
                </div>
              )}
              {invitation && wrongAccount ? (
                <div className="account-entry__actions">{signOutButton}</div>
              ) : invitation ? (
                <>
                  <div className="account-entry__actions">
                    {signOutButton}
                    <Button
                      variant="primary"
                      pending={busy || (mutation.isError && preview.isFetching)}
                      pendingLabel="Joining…"
                      onClick={() => void join()}
                    >
                      <CheckGlyph /> Accept invitation
                    </Button>
                  </div>
                  {passkeyPanel}
                </>
              ) : (
                <>
                  <LazyBoundary
                    key={`${apiBase}:${session.data.principal.id}`}
                    load={loadGuestDeviceOnboarding}
                    componentProps={{
                      apiBase,
                      principalId: session.data.principal.id,
                      destination,
                      onWorkChange: (next?: SharedWorkDestination) => {
                        setJoined(false);
                        setDestination(next);
                      },
                      onAccountRequired: () => {
                        setJoined(false);
                        void client.resetQueries({
                          queryKey: ['account', apiBase, 'session'],
                        });
                      },
                    }}
                    pending={
                      <SkeletonList count={2} label="Opening shared Projects" />
                    }
                  />
                  {destination?.projectId ? (
                    <details className="account-entry__account">
                      <summary>
                        Account · {session.data.principal.display}
                      </summary>
                      {stationAddress}
                      {accountControls}
                    </details>
                  ) : (
                    accountControls
                  )}
                </>
              )}
            </>
          ) : login?.kind === 'redirect' ? (
            <div className="account-entry__actions">
              {externalChoices}
              <Button
                variant="primary"
                onClick={() => {
                  window.location.assign(
                    `${apiBase}/api/account-auth${login.startPath}`,
                  );
                }}
              >
                Continue to sign in
              </Button>
            </div>
          ) : login?.kind === 'email-password' ||
            login?.kind === 'username-password' ? (
            <AccountSignInChoices
              requiresEmail={needsVerifiedEmail && mode === 'sign-in'}
              hasProvider={preferExternal}
              providers={externalChoices}
            >
              <form
                className="account-entry__credentials"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                {invitation &&
                  !needsVerifiedEmail &&
                  login.signUpPath &&
                  (mode === 'sign-in' || mode === 'register') && (
                    <fieldset
                      className="segmented account-entry__modes"
                      disabled={busy}
                    >
                      <legend className="sr-only">Station account</legend>
                      <button
                        type="button"
                        className="segmented__option"
                        aria-pressed={mode === 'sign-in'}
                        onClick={() =>
                          mode !== 'sign-in' && changeMode('sign-in')
                        }
                      >
                        Existing account
                      </button>
                      <button
                        type="button"
                        className="segmented__option"
                        aria-pressed={mode === 'register'}
                        onClick={() =>
                          mode !== 'register' && changeMode('register')
                        }
                      >
                        Create an account
                      </button>
                    </fieldset>
                  )}
                {mode === 'register' && login.kind === 'email-password' && (
                  <label>
                    Your name
                    <input
                      required
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      autoComplete="name"
                      disabled={busy}
                    />
                  </label>
                )}
                {mode !== 'reset' && (
                  <label>
                    {login.kind === 'username-password'
                      ? 'Username'
                      : 'Email address'}
                    <input
                      type={
                        login.kind === 'username-password' ? 'text' : 'email'
                      }
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      autoComplete={
                        login.kind === 'username-password'
                          ? 'username'
                          : 'email'
                      }
                      autoCapitalize="none"
                      spellCheck={false}
                      disabled={busy}
                    />
                  </label>
                )}
                {mode !== 'recover' && (
                  <div className="account-entry__password">
                    <label>
                      {mode === 'reset' ? 'New password' : 'Password'}
                      <input
                        type={showPassword ? 'text' : 'password'}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        required
                        placeholder={
                          mode === 'sign-in'
                            ? undefined
                            : 'At least 12 characters'
                        }
                        minLength={mode === 'sign-in' ? undefined : 12}
                        maxLength={128}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        autoComplete={
                          mode === 'sign-in'
                            ? 'current-password'
                            : 'new-password'
                        }
                        disabled={busy}
                      />
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      tone="link"
                      disabled={busy}
                      onClick={() => setShowPassword((visible) => !visible)}
                    >
                      {showPassword ? 'Hide' : 'Show'}{' '}
                      <span className="sr-only">password</span>
                    </Button>
                  </div>
                )}
                <div className="account-entry__actions">
                  {login.kind === 'username-password' && mode === 'sign-in' && (
                    <details className="account-entry__help">
                      <summary>Help</summary>
                      <p>Ask the Station operator for a recovery link.</p>
                    </details>
                  )}
                  {passkeyMode && (
                    <Button
                      aria-label={passkeyLabels[passkeyMode]}
                      disabled={busy}
                      onClick={() => void passkeyEntry(passkeyMode)}
                    >
                      <LockGlyph /> Passkey
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    type="submit"
                    aria-label={
                      !busy && mode === 'register' && createAndSignIn
                        ? 'Create account and sign in'
                        : undefined
                    }
                    pending={busy}
                    pendingLabel="Working…"
                  >
                    {mode === 'register'
                      ? 'Create account'
                      : mode === 'recover'
                        ? 'Send reset link'
                        : mode === 'reset'
                          ? 'Update password'
                          : 'Sign in'}
                  </Button>
                </div>
              </form>
              <div className="account-entry__actions">
                {mode !== 'sign-in' &&
                  (mode !== 'register' || !invitation || !login.signUpPath) && (
                    <Button
                      disabled={busy}
                      onClick={() => changeMode('sign-in')}
                    >
                      Back to sign in
                    </Button>
                  )}
                {mode === 'sign-in' && endpoint('request-recovery') && (
                  <Button
                    variant="ghost"
                    tone="link"
                    disabled={busy}
                    onClick={() => changeMode('recover')}
                  >
                    Forgot password?
                  </Button>
                )}
                {!preferExternal && externalChoices}
              </div>
            </AccountSignInChoices>
          ) : externalChoices?.length ? (
            <div className="account-entry__actions">{externalChoices}</div>
          ) : (
            <p>
              This provider uses its own sign-in interface. Contact the Station
              operator for its login link.
            </p>
          )}
          {checkWaiting && (
            <p role="status">
              Station is busy checking sign-ins. Trying again in a moment.
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert">{error}</p>}
        </PageFrame>
      </div>
    </main>
  );
}
