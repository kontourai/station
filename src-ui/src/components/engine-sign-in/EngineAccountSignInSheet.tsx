import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import {
  useEngineAccountAttemptQuery,
  useEngineAccountLoginMutation,
  useEngineAccountLoginQuery,
  useEngineAccountsQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Input } from '@kontourai/ui/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { copyToClipboard } from '../../lib/clipboard';
import { stationIdentityKey } from '../../lib/newChatIntent';
import { openExternalLink } from '../../platform/openExternalLink';
import { describeStationFailure } from '../../utils/stationFailure';
import { subscriptionName } from '../../views/providers/provider-rows';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { AgentIcon } from '../icons/AgentIcon';
import { ErrorState, SkeletonBlock } from '../state';
import { providerSignInLink } from './sign-in-links';
import './EngineAccountSignInSheet.css';

/** How often the sheet asks the engine again whether it is signed in. */
const RECHECK_MS = 4000;

/** What the server says when the login a code was meant for has ended. */
const NO_LONGER_ACCEPTING = 'This sign-in is no longer accepting a code.';

type ApiScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/**
 * What a refused sign-in request says. The login routes answer with Station's
 * own sentence ("Paste the code shown by Claude."), which the SDK raises as a
 * plain error: that sentence is the one to show. Anything else (a network
 * failure, an HTTP error) goes through the shared translator.
 */
function sentenceFor(error: unknown): string {
  return error instanceof Error &&
    error.constructor === Error &&
    error.message.trim()
    ? error.message
    : describeStationFailure(error).body;
}

/**
 * Whose sign-in this sheet is showing. The sheet owns an attempt only once the
 * server has acknowledged the id the sheet sent (`yours`); a start that meets a
 * login somebody else started comes back `other`, and is shown as already
 * running, never adopted: no code field and no cancel for it.
 */
type Ack = 'yours' | 'other' | 'none';

function SheetBody({
  engineId,
  engineName,
  command,
  hostName,
  scope,
  messageKept,
  signedInElsewhere,
  onNamedAccount,
  recheck,
  stale,
  onClose,
  onSignedIn,
}: {
  engineId: string;
  engineName: string;
  command: string;
  hostName: string;
  /** The Station this sheet opened on; every request it makes goes there. */
  scope: ApiScope;
  messageKept: boolean;
  /** The page is now connected to another Station: this sheet starts nothing more. */
  stale: boolean;
  signedInElsewhere: boolean;
  onNamedAccount?: () => void;
  recheck?: () => void;
  onClose: () => void;
  onSignedIn: (account: {
    activeProfileRef: string | null;
    namespace?: string;
  }) => void;
}) {
  // This sheet's own read (see `own`): nothing a row beside it cached counts.
  const ownRead = useRef(randomCorrelationId());
  const accounts = useEngineAccountsQuery(engineId, scope, true, {
    own: ownRead.current,
  });
  // What this sheet shows and starts from is a read that completed after it
  // opened, never one a row beside it cached: the terminal command, the sign-in
  // state and the permission are all read here, and a read that fails hides
  // them. The read is the sheet's own (it shares no cache entry), so a success
  // is by construction a read made since it opened, whatever any other view
  // cached or whenever it did.
  const freshRead = accounts.isSuccess && !accounts.isError;
  const checkingAccounts =
    accounts.isLoading || (!accounts.isError && !freshRead);
  // What runs on the account before this sheet has started anything: a login
  // already running there is somebody else's.
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const loginQuery = useEngineAccountLoginQuery(
    engineId,
    null,
    scope,
    attemptId === null,
  );
  const attemptQuery = useEngineAccountAttemptQuery(
    engineId,
    scope,
    attemptId ?? '',
    attemptId !== null,
  );
  const mutation = useEngineAccountLoginMutation(engineId, null, scope);
  // Cancelling has a mutation of its own: it must go out even while the start
  // is still pending, and a reset of the start's must not swallow it.
  const cancelling = useEngineAccountLoginMutation(engineId, null, scope);
  // The id of the attempt this sheet last started. A cancel by id reaches the
  // server whether or not it has registered the start yet, and never stops a
  // newer attempt.
  const attemptRef = useRef<string | null>(null);
  const [ack, setAck] = useState<{
    owner: Ack;
    login: NonNullable<typeof attemptQuery.data>['login'];
  } | null>(null);
  const [starting, setStarting] = useState(false);
  // Set when the sheet is dismissed or its Station is left: nothing starts after.
  const gone = useRef(false);
  const staleRef = useRef(stale);
  staleRef.current = stale;
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [failure, setFailure] = useState('');
  // The server said where this engine keeps its sign-in is no longer where the
  // sheet opened: a new attempt would be refused again, so only Cancel is left.
  const [moved, setMoved] = useState(false);
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  // The credential namespace the account was read in when this sheet opened:
  // what a held start is bound to, whatever it reads once signed in.
  const namespaceAtOpen = useRef<string | undefined>(undefined);
  const started = useRef(false);
  const done = useRef(false);
  const opened = useRef('');

  // Add must not start a default login for a connection that runs on a
  // named account. Decide from this sheet's own read before offering a command.
  const useNamedAccount = Boolean(
    freshRead && accounts.data?.activeProfileRef && onNamedAccount,
  );
  useEffect(() => {
    if (!useNamedAccount || stale || done.current) return;
    done.current = true;
    onNamedAccount?.();
  }, [useNamedAccount, stale, onNamedAccount]);
  const account =
    freshRead && !useNamedAccount
      ? accounts.data?.accounts.find((entry) => entry.ref === null)
      : undefined;

  // Whether this caller may sign in at all: the accounts read says so with the
  // same check the login routes use. A server that does not say falls back to
  // the grant check.
  const serverSaysAllowed = freshRead
    ? accounts.data?.allowed?.signIn
    : undefined;
  const grant = useQuery({
    queryKey: ['engine-sign-in-authority', scope.apiBase, scope.authorityKey],
    enabled: freshRead && serverSaysAllowed === undefined,
    queryFn: ({ signal }) =>
      getAuthorityObservation(scope.apiBase, { requestScope: scope, signal }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const allowed: boolean | undefined =
    serverSaysAllowed ??
    (grant.isError
      ? // Not knowable: the route decides, and says so if it refuses.
        true
      : grant.data
        ? grant.data.grant.kind === 'operator' ||
          grant.data.grant.grantedScopes.includes('engine:login')
        : undefined);

  if (namespaceAtOpen.current === undefined && account?.namespace !== undefined)
    namespaceAtOpen.current = account.namespace;
  const polled = attemptQuery.data;
  // After the server has acknowledged the attempt, its own answer by id is the
  // truth about it; before that, the acknowledgement itself.
  const login = attemptId
    ? polled
      ? polled.login
      : (ack?.login ?? null)
    : (loginQuery.data ?? null);
  const live =
    !!login &&
    ['starting', 'awaiting-code', 'awaiting-approval', 'verifying'].includes(
      login.phase,
    );
  // Owned only on the server's say-so: its answer to the start, or its answer
  // to a read by the id this sheet sent. Another attempt's login is `other`.
  const owner: Ack | undefined =
    ack?.owner === 'other' || polled?.attempt === 'other'
      ? 'other'
      : ack?.owner === 'yours' || polled?.attempt === 'yours'
        ? 'yours'
        : undefined;
  const mine = owner === 'yours';
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const refetchAccounts = accounts.refetch;
  const refetchAttempt = attemptQuery.refetch;
  const recheckRef = useRef(recheck);
  recheckRef.current = recheck;
  // The inventory's word counts only where the account read cannot give its own
  // (a connection that keeps its sign-in in a folder of its own).
  const signedIn =
    account?.authState === 'authenticated' ||
    (account?.authState === 'unknown' && signedInElsewhere);

  const cancelAttempt = (id: string) =>
    cancelling.mutateAsync({ kind: 'cancel', attemptId: id });

  const start = () => {
    if (gone.current || staleRef.current) return;
    setFailure('');
    setCodeError('');
    const id = randomCorrelationId();
    attemptRef.current = id;
    setAttemptId(id);
    setAck(null);
    setStarting(true);
    mutation.mutate(
      {
        kind: 'start',
        attemptId: id,
        // The namespace the sheet read when it opened: the server compares it
        // with the current one before it reserves the attempt or spawns.
        ...(namespaceAtOpen.current !== undefined
          ? { namespace: namespaceAtOpen.current }
          : {}),
      },
      {
        onSuccess: (result) => {
          if (attemptRef.current !== id) return;
          setAck({ owner: result.attempt, login: result.login });
        },
        onError: (error) => {
          if (attemptRef.current !== id) return;
          setFailure(sentenceFor(error));
          if (
            error instanceof Error &&
            'code' in error &&
            error.code === 'sign_in_namespace_changed'
          ) {
            setMoved(true);
            void refetchAccounts();
          }
        },
        onSettled: () => {
          mutation.reset();
          if (attemptRef.current !== id) return;
          setStarting(false);
          void refetchAttempt();
        },
      },
    );
  };

  // Opening the sheet is the person's go-ahead: the sign-in starts once the
  // engine has said it is signed out, offers a login Station can run and this
  // caller may run it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: start is a fresh closure each render; the ref makes this once per open.
  useEffect(() => {
    if (started.current || stale || !account || loginQuery.isLoading) return;
    if (account.authState !== 'unauthenticated') return;
    if (account.login === 'unavailable') return;
    if (allowed === undefined) return;
    // A Station that names namespaces and has not named this one cannot be
    // asked to start as shown: nothing is started.
    if (account.signInAllowed !== undefined && account.namespace === undefined)
      return;
    started.current = true;
    if (!allowed) return;
    // A login already running was not started by this sheet: it is left alone,
    // not adopted (its code field, page and cancel belong to whoever started it).
    if (live) return;
    start();
  }, [account, allowed, live, loginQuery.isLoading, stale]);

  // The engine's own answer ends the wait, whichever way the person signed in
  // (this sheet's login or the command in their own terminal).
  useEffect(() => {
    if (done.current || !signedIn || stale) return;
    done.current = true;
    onSignedIn({
      activeProfileRef: accounts.data?.activeProfileRef ?? null,
      ...(namespaceAtOpen.current !== undefined
        ? { namespace: namespaceAtOpen.current }
        : {}),
    });
  }, [signedIn, stale, onSignedIn, accounts.data?.activeProfileRef]);
  const phase = login?.phase;
  useEffect(() => {
    if (phase === 'completed') {
      void refetchAccounts();
      recheckRef.current?.();
    }
  }, [phase, refetchAccounts]);

  // "Station checks again on its own": the same read the sheet opened with.
  useEffect(() => {
    if (signedIn) return;
    const timer = setInterval(() => {
      void refetchAccounts();
      recheckRef.current?.();
    }, RECHECK_MS);
    return () => clearInterval(timer);
  }, [signedIn, refetchAccounts]);

  const openSignInPage = (link: string | undefined) => {
    const safe = providerSignInLink(link);
    if (!safe) {
      setFailure('The sign-in link is not one Station can open. Start again.');
      return;
    }
    void openExternalLink(safe).catch(() =>
      setFailure('The sign-in page could not be opened. Try opening it again.'),
    );
  };
  // The page the engine asks the person to approve in opens by itself, once,
  // for this sheet's own attempt only.
  const link =
    mine && live && providerSignInLink(login?.verificationUri)
      ? login?.verificationUri
      : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: openSignInPage is a fresh closure each render; the ref keeps this to one open per link.
  useEffect(() => {
    if (!link || opened.current === link) return;
    opened.current = link;
    openSignInPage(link);
  }, [link]);

  // The sheet going away for any reason (Cancel, the close button, Escape, the
  // page leaving first run) stops the attempt it started, unless the engine has
  // already said it is signed in. It goes out by the attempt's id, so it is
  // effective before the start has registered anything, and the server stops
  // only the login that id started.
  const cancelOnLeave = useRef<() => void>(() => undefined);
  cancelOnLeave.current = () => {
    gone.current = true;
    const id = attemptRef.current;
    // A start that met somebody else's login started nothing: there is no
    // attempt of this sheet's to stop, and theirs is not touched.
    if (!id || done.current || ownerRef.current === 'other') return;
    attemptRef.current = null;
    void cancelAttempt(id).catch(() => undefined);
  };
  // A mount after a cleanup is the same open (a development double mount):
  // only a real leave ends it.
  useEffect(() => {
    gone.current = false;
    return () => cancelOnLeave.current();
  }, []);

  const close = () => {
    cancelOnLeave.current();
    onClose();
  };

  // Try again: the failed attempt is stopped by its id first, then a new one
  // starts. The attempt keeps its id until that stop has resolved, so a dismissal
  // meanwhile still finds it, and nothing starts once the sheet is gone.
  const tryAgain = async () => {
    const previous = attemptRef.current;
    if (previous) await cancelAttempt(previous).catch(() => undefined);
    if (gone.current || staleRef.current || attemptRef.current !== previous)
      return;
    start();
  };

  const asksForCode = mine && login?.phase === 'awaiting-code';
  const checking = mine && login?.phase === 'verifying';
  const waiting = starting || (mine && live);
  const failed = mine && !live && login?.phase === 'failed';
  // The engine's bare command signs in the account this sheet checks only when
  // the server has said so. Until it has (loading, an error, an older server)
  // no command is shown.
  const commandReaches = account?.terminalSignIn === true;
  // Why Station does not sign this account in from here, when it says. A
  // connection on Station's app home also reads `terminalSignIn: false` and is
  // signed in from here, so that field alone says nothing about why.
  const unavailableReason = account?.signInUnavailable;
  const ownFolder =
    !!account &&
    unavailableReason !== undefined &&
    !signedIn &&
    !waiting &&
    allowed !== false;
  const byHand =
    !!account &&
    account.login === 'unavailable' &&
    !signedIn &&
    !waiting &&
    !ownFolder &&
    allowed !== false;
  // Somebody else's login is running (another window, a start that met one, or
  // an attempt that was taken over): this sheet waits for the engine's own answer.
  const foreign =
    !signedIn &&
    !starting &&
    (owner === 'other' || (attemptId === null && live));
  // The login this sheet's own start was refused, or its signed-out account
  // with nothing running: a way to start one.
  const canStartNow =
    !!account &&
    allowed === true &&
    account.authState === 'unauthenticated' &&
    account.login !== 'unavailable' &&
    !signedIn &&
    !waiting &&
    !foreign &&
    !failed &&
    !failure &&
    started.current &&
    attemptId === null;

  return (
    <Dialog
      title={
        <span className="engine-sign-in-sheet__title">
          <AgentIcon agent={{ name: engineName, slug: engineId }} size={24} />
          Sign in to {engineName}
        </span>
      }
      subtitle={`${engineName} keeps its own sign-in. Station never sees your password.`}
      closeLabel={`Close sign in to ${engineName}`}
      onClose={close}
      overlayClassName="engine-sign-in-sheet__overlay responsive-sheet"
      footer={
        <>
          {messageKept && (
            <span className="engine-sign-in-sheet__kept">
              Your message is kept.
            </span>
          )}
          <Button onClick={close}>Cancel</Button>
        </>
      }
    >
      <div className="engine-sign-in-sheet">
        {checkingAccounts ? (
          <SkeletonBlock count={2} label="Checking sign-in" />
        ) : accounts.isError ? (
          <ErrorState
            variant="compact"
            title={`Station could not check ${engineName}’s sign-in`}
            description={sentenceFor(accounts.error)}
            action={
              <Button onClick={() => void refetchAccounts()}>Retry</Button>
            }
          />
        ) : (
          <>
            {waiting && (
              <div
                className="engine-sign-in-sheet__waiting"
                role="status"
                aria-live="polite"
              >
                <span
                  className="button__spinner engine-sign-in-sheet__spinner"
                  aria-hidden="true"
                />
                <div>
                  <p className="engine-sign-in-sheet__waiting-title">
                    {checking
                      ? 'Checking sign-in…'
                      : starting || login?.phase === 'starting'
                        ? 'Starting sign-in…'
                        : 'Finish signing in in your browser'}
                  </p>
                  {!checking && !starting && login?.phase !== 'starting' && (
                    <p className="engine-sign-in-sheet__waiting-text">
                      {asksForCode
                        ? `${engineName} opened its sign-in page. Approve access there, then paste the code it shows. `
                        : `${engineName} opened its sign-in page. `}
                      This closes by itself once {engineName} says you’re signed
                      in.
                    </p>
                  )}
                  {mine && login?.userCode && (
                    <p className="engine-sign-in-sheet__waiting-text">
                      Enter this code there:{' '}
                      <code className="engine-sign-in-sheet__user-code">
                        {login.userCode}
                      </code>
                    </p>
                  )}
                </div>
              </div>
            )}
            {foreign && (
              <p className="engine-sign-in-sheet__waiting-text" role="status">
                A sign-in is already running for {engineName} on {hostName}.
                This closes by itself once {engineName} says you’re signed in.
              </p>
            )}
            {allowed === false && !signedIn && (
              <p className="engine-sign-in-sheet__waiting-text">
                Sign-in access is disabled for this device.
              </p>
            )}
            {ownFolder && unavailableReason === 'own-folder' && (
              <>
                <p className="engine-sign-in-sheet__waiting-text">
                  {engineName} keeps this connection’s sign-in in a folder of
                  its own, so Station can’t sign it in from here.
                </p>
                <p className="engine-sign-in-sheet__waiting-text">
                  Sign in to {engineName} the way this connection was set up on{' '}
                  {hostName}. This closes by itself once {engineName} says
                  you’re signed in.
                </p>
              </>
            )}
            {ownFolder && unavailableReason !== 'own-folder' && (
              <>
                <p className="engine-sign-in-sheet__waiting-text">
                  {unavailableReason === 'connect-through'
                    ? `This connection takes ${engineName} through a saved proxy, so its chats use the proxy’s key, not a ${engineName} sign-in.`
                    : `This connection’s custom settings give ${engineName} a key of its own, so its chats don’t use a ${engineName} sign-in.`}
                </p>
                <p className="engine-sign-in-sheet__waiting-text">
                  {`To use your ${engineName} account instead, choose ${subscriptionName(engineId)} under Runs through in Customize › Engines.`}
                </p>
              </>
            )}
            {byHand &&
              (commandReaches ? (
                <p className="engine-sign-in-sheet__waiting-text">
                  Station can’t start {engineName}’s sign-in itself with the
                  version on {hostName}. Sign in with the command below.
                </p>
              ) : (
                <p className="engine-sign-in-sheet__waiting-text">
                  Station can’t start {engineName}’s sign-in itself with the
                  version on {hostName}.
                </p>
              ))}
            {(failed || failure) && (
              <ErrorState
                variant="compact"
                title="The sign-in did not finish"
                description={failure || login?.reason || 'Try again.'}
                action={
                  account &&
                  account.login !== 'unavailable' &&
                  allowed &&
                  !moved ? (
                    <Button
                      onClick={() => void tryAgain()}
                      pending={mutation.isPending}
                    >
                      Try again
                    </Button>
                  ) : undefined
                }
              />
            )}
            {canStartNow && (
              <Button variant="primary" onClick={start}>
                Sign in
              </Button>
            )}
            {mine && live && providerSignInLink(login?.verificationUri) && (
              <div className="engine-sign-in-sheet__links">
                <Button
                  variant="link"
                  onClick={() => openSignInPage(login?.verificationUri)}
                >
                  Open the sign-in page again
                </Button>
              </div>
            )}
            {asksForCode && (
              <form
                className="engine-sign-in-sheet__code"
                onSubmit={(event) => {
                  event.preventDefault();
                  const value = code.trim();
                  const id = attemptRef.current;
                  if (!value || !id || mutation.isPending) return;
                  setCode('');
                  setCodeError('');
                  mutation.mutate(
                    { kind: 'code', code: value, attemptId: id },
                    {
                      onError: (error) => {
                        if (attemptRef.current !== id) return;
                        const sentence = sentenceFor(error);
                        // A login that has ended is a failure of the sign-in;
                        // one still waiting is a code to paste again.
                        if (sentence === NO_LONGER_ACCEPTING)
                          setFailure(sentence);
                        else setCodeError(sentence);
                      },
                      onSettled: () => {
                        mutation.reset();
                        void refetchAttempt();
                      },
                    },
                  );
                }}
              >
                <Field
                  label={`Code from ${engineName}`}
                  htmlFor="engine-sign-in-code"
                  error={codeError || undefined}
                >
                  <Input
                    id="engine-sign-in-code"
                    type="password"
                    autoComplete="off"
                    value={code}
                    onChange={(event) => {
                      setCode(event.target.value);
                      if (codeError) setCodeError('');
                    }}
                    maxLength={2048}
                    required
                  />
                </Field>
                <Button
                  type="submit"
                  variant="primary"
                  pending={mutation.isPending}
                >
                  Finish sign-in
                </Button>
              </form>
            )}
            {commandReaches && (
              <>
                <h3 className="engine-sign-in-sheet__section">
                  Prefer your own terminal?
                </h3>
                <div className="engine-sign-in-sheet__codebox">
                  <code>{command}</code>
                  <Button
                    size="sm"
                    aria-label={`Copy the ${engineName} sign-in command`}
                    onClick={() => {
                      void copyToClipboard(command).then((ok) =>
                        setCopied(ok ? 'yes' : 'failed'),
                      );
                    }}
                  >
                    {copied === 'yes'
                      ? 'Copied'
                      : copied === 'failed'
                        ? "Can't copy"
                        : 'Copy'}
                  </Button>
                </div>
                <p className="engine-sign-in-sheet__hint">
                  Run it on {hostName}, then come back. Station checks again on
                  its own.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Signing in to Claude Code or Codex from Home: Station starts the engine's own
 * login for its default account, the person approves it in a browser, and the
 * sheet closes by itself once the engine says it is signed in. The engine's own
 * terminal command is the way to do it by hand, with the same automatic
 * re-check. Station never signs in an account that is already signed in.
 */
export function EngineAccountSignInSheet(props: {
  engineId: string;
  engineName: string;
  /** The engine's own sign-in command, as the person would run it in a terminal. */
  command: string;
  hostName: string;
  /** A message waits in the composer: the footer says it is kept. */
  messageKept: boolean;
  /**
   * Station's connection inventory already shows this engine signed in. It is
   * the way a connection that keeps its sign-in in a folder of its own is seen
   * to be signed in, since that account's status is not read here.
   */
  signedInElsewhere?: boolean;
  /** Open account selection instead of signing into an unused default account. */
  onNamedAccount?: () => void;
  /** Read the connection inventory again; called with each re-check. */
  recheck?: () => void;
  onClose: () => void;
  /** The engine says its default account is signed in; `activeProfileRef` is the saved account sessions run on, if any. */
  onSignedIn: (account: {
    activeProfileRef: string | null;
    namespace?: string;
  }) => void;
}) {
  const live = useHostRequestAuthorityScope();
  // The Station this sheet opened on, fixed for its life: a reconnect to another
  // Station closes it rather than moving it, and anything it still has to cancel
  // is cancelled on the Station it was started on.
  const opened = useRef<ApiScope | null>(null);
  if (!opened.current && live) opened.current = live;
  const scope = opened.current;
  const stale =
    !!scope &&
    (!live || stationIdentityKey(live) !== stationIdentityKey(scope));
  const { onClose } = props;
  useEffect(() => {
    if (stale) onClose();
  }, [stale, onClose]);
  if (!scope)
    return (
      <Dialog
        title={`Sign in to ${props.engineName}`}
        closeLabel={`Close sign in to ${props.engineName}`}
        onClose={props.onClose}
        footer={<Button onClick={props.onClose}>Cancel</Button>}
      >
        <p>Connect to this Station to sign in.</p>
      </Dialog>
    );
  const { signedInElsewhere = false, ...rest } = props;
  return (
    <SheetBody
      key={props.engineId}
      {...rest}
      signedInElsewhere={signedInElsewhere}
      scope={scope}
      stale={stale}
    />
  );
}
