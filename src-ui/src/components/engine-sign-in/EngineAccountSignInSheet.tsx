import {
  useEngineAccountLoginMutation,
  useEngineAccountLoginQuery,
  useEngineAccountsQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Input } from '@kontourai/ui/react';
import { useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { copyToClipboard } from '../../lib/clipboard';
import { openExternalLink } from '../../platform/openExternalLink';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { AgentIcon } from '../icons/AgentIcon';
import { ErrorState, SkeletonBlock } from '../state';
import './EngineAccountSignInSheet.css';

/** How often the sheet asks the engine again whether it is signed in. */
const RECHECK_MS = 4000;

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

/** An https link with no credentials in it, or nothing: never a link to follow blindly. */
function safeSignInLink(link: string | undefined): string | undefined {
  if (!link) return undefined;
  try {
    const url = new URL(link);
    return url.protocol === 'https:' && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where the sheet opens a sign-in page by itself. Only a provider's own sign-in
 * origin: the link comes from the engine's output, so anything else is left to
 * the person's explicit "Open the sign-in page" and never opens on its own.
 */
const TRUSTED_SIGN_IN_HOSTS = new Set([
  'claude.com',
  'claude.ai',
  'platform.claude.com',
  'console.anthropic.com',
  'auth.openai.com',
  'chatgpt.com',
]);
function opensByItself(link: string | undefined): boolean {
  const safe = safeSignInLink(link);
  return Boolean(safe && TRUSTED_SIGN_IN_HOSTS.has(new URL(safe).hostname));
}

function SheetBody({
  engineId,
  engineName,
  command,
  hostName,
  scope,
  messageKept,
  onClose,
  onSignedIn,
}: {
  engineId: string;
  engineName: string;
  command: string;
  hostName: string;
  scope: ApiScope;
  messageKept: boolean;
  onClose: () => void;
  onSignedIn: (account: { activeProfileRef: string | null }) => void;
}) {
  const accounts = useEngineAccountsQuery(engineId, scope, true);
  const loginQuery = useEngineAccountLoginQuery(engineId, null, scope, true);
  const mutation = useEngineAccountLoginMutation(engineId, null, scope);
  // Cancelling has a mutation of its own: it must go out even while the start
  // is still pending, and a reset of the start's must not swallow it.
  const cancelling = useEngineAccountLoginMutation(engineId, null, scope);
  // The id of the attempt this sheet last started. A cancel by id reaches the
  // server whether or not it has registered the start yet, and never stops a
  // newer attempt.
  const attemptId = useRef<string | null>(null);
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState('');
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const [startedHere, setStartedHere] = useState(false);
  const started = useRef(false);
  const done = useRef(false);
  const opened = useRef('');

  const account = accounts.data?.accounts.find((entry) => entry.ref === null);
  const login = loginQuery.data;
  const live =
    !!login &&
    ['starting', 'awaiting-code', 'awaiting-approval', 'verifying'].includes(
      login.phase,
    );
  const refetchAccounts = accounts.refetch;
  const refetchLogin = loginQuery.refetch;
  const signedIn = account?.authState === 'authenticated';

  const cancelAttempt = (id: string) =>
    cancelling.mutateAsync({ kind: 'cancel', attemptId: id });

  const start = () => {
    setFailure('');
    setStartedHere(true);
    const id = randomCorrelationId();
    attemptId.current = id;
    mutation.mutate(
      { kind: 'start', attemptId: id },
      {
        onError: (error) => setFailure(sentenceFor(error)),
        onSettled: () => {
          mutation.reset();
          void refetchLogin();
        },
      },
    );
  };

  // Opening the sheet is the person's go-ahead: the sign-in starts once the
  // engine has said it is signed out and offers a login Station can run.
  // biome-ignore lint/correctness/useExhaustiveDependencies: start is a fresh closure each render; the ref makes this once per open.
  useEffect(() => {
    if (started.current || !account || loginQuery.isLoading) return;
    if (account.authState !== 'unauthenticated') return;
    if (account.login === 'unavailable') return;
    started.current = true;
    // A login already running was not started by this sheet: it is left alone,
    // not adopted (its code field, page and cancel belong to whoever started it).
    if (live) return;
    start();
  }, [account, live, loginQuery.isLoading]);

  // The engine's own answer ends the wait, whichever way the person signed in
  // (this sheet's login or the command in their own terminal).
  useEffect(() => {
    if (done.current || !signedIn) return;
    done.current = true;
    onSignedIn({ activeProfileRef: accounts.data?.activeProfileRef ?? null });
  }, [signedIn, onSignedIn, accounts.data?.activeProfileRef]);
  const phase = login?.phase;
  useEffect(() => {
    if (phase === 'completed') void refetchAccounts();
  }, [phase, refetchAccounts]);

  // "Station checks again on its own": the same read the sheet opened with.
  useEffect(() => {
    if (signedIn) return;
    const timer = setInterval(() => void refetchAccounts(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [signedIn, refetchAccounts]);

  const openSignInPage = (link: string | undefined) => {
    const safe = safeSignInLink(link);
    if (!safe) {
      setFailure('The sign-in link is not one Station can open. Start again.');
      return;
    }
    void openExternalLink(safe).catch(() =>
      setFailure('The sign-in page could not be opened. Try opening it again.'),
    );
  };
  // The page the engine asks the person to approve in opens by itself, once.
  const link =
    startedHere && live && opensByItself(login?.verificationUri)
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
  // effective before the start has registered anything.
  const cancelOnLeave = useRef<() => void>(() => undefined);
  cancelOnLeave.current = () => {
    const id = attemptId.current;
    if (!id || done.current) return;
    attemptId.current = null;
    void cancelAttempt(id).catch(() => undefined);
  };
  useEffect(() => () => cancelOnLeave.current(), []);

  const close = () => {
    cancelOnLeave.current();
    onClose();
  };

  // Try again: the failed attempt is stopped by its id first, then a new one starts.
  const tryAgain = async () => {
    const previous = attemptId.current;
    if (previous) {
      attemptId.current = null;
      await cancelAttempt(previous).catch(() => undefined);
    }
    start();
  };

  const asksForCode = startedHere && login?.phase === 'awaiting-code';
  const checking = startedHere && login?.phase === 'verifying';
  const waiting = startedHere && live;
  const failed = startedHere && !live && login?.phase === 'failed';
  // The engine's bare command signs in the account this sheet checks, unless the
  // connection keeps its sign-in in a folder of its own (the server says so).
  const commandReaches = account?.terminalSignIn !== false;
  const byHand =
    !!account &&
    account.login === 'unavailable' &&
    !signedIn &&
    !waiting &&
    commandReaches;
  const ownFolder = !!account && !commandReaches && !signedIn && !waiting;
  // Somebody else's login is running (another window, or an earlier attempt
  // that is still being stopped): this sheet waits for the engine's own answer.
  const foreign = live && !startedHere && !signedIn;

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
      overlayClassName="engine-sign-in-sheet__overlay"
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
        {accounts.isLoading ? (
          <SkeletonBlock count={2} label="Checking sign-in" />
        ) : accounts.isError ? (
          <ErrorState
            variant="compact"
            title={`Station could not check ${engineName}'s sign-in`}
            description="Try again, or sign in with the command below."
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
                      : login?.phase === 'starting'
                        ? 'Starting sign-in…'
                        : 'Finish signing in in your browser'}
                  </p>
                  {!checking && login?.phase !== 'starting' && (
                    <p className="engine-sign-in-sheet__waiting-text">
                      {asksForCode
                        ? `${engineName} opened its sign-in page. Approve access there, then paste the code it shows. `
                        : `${engineName} opened its sign-in page. `}
                      This closes by itself once {engineName} says you’re signed
                      in.
                    </p>
                  )}
                  {login?.userCode && (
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
              <p className="engine-sign-in-sheet__waiting-text">
                A sign-in for {engineName} is already running on {hostName}.
                This closes by itself once {engineName} says you’re signed in.
              </p>
            )}
            {ownFolder && (
              <p className="engine-sign-in-sheet__waiting-text">
                {engineName} keeps its sign-in for this connection in a folder
                of its own, so Station can’t sign it in from here.
              </p>
            )}
            {byHand && (
              <p className="engine-sign-in-sheet__waiting-text">
                Station can’t start {engineName}’s sign-in itself with the
                version on {hostName}. Sign in with the command below.
              </p>
            )}
            {(failed || failure) && (
              <ErrorState
                variant="compact"
                title="The sign-in did not finish"
                description={failure || login?.reason || 'Try again.'}
                action={
                  account && account.login !== 'unavailable' ? (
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
            {waiting && safeSignInLink(login?.verificationUri) && (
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
                  if (!value || mutation.isPending) return;
                  setCode('');
                  mutation.mutate(
                    { kind: 'code', code: value },
                    {
                      onError: (error) => setFailure(sentenceFor(error)),
                      onSettled: () => {
                        mutation.reset();
                        void refetchLogin();
                      },
                    },
                  );
                }}
              >
                <Field
                  label={`Code from ${engineName}`}
                  htmlFor="engine-sign-in-code"
                >
                  <Input
                    id="engine-sign-in-code"
                    type="password"
                    autoComplete="off"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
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
          </>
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
              Run it on {hostName}, then come back. Station checks again on its
              own.
            </p>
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
  onClose: () => void;
  /** The engine says its default account is signed in; `activeProfileRef` is the saved account sessions run on, if any. */
  onSignedIn: (account: { activeProfileRef: string | null }) => void;
}) {
  const scope = useHostRequestAuthorityScope();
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
  return <SheetBody {...props} scope={scope} />;
}
