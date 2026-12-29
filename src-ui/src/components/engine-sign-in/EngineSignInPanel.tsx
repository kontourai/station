import type {
  EngineSignInAttempt,
  EngineSignInMethod,
  EngineSignInView,
} from '@kontourai/station-sdk/engine-sign-in';
import {
  useEngineCredentialMutation,
  useEngineSignInAttemptQuery,
  useEngineSignInCheckMutation,
  useEngineSignInMutation,
  useEngineSignInQuery,
} from '@kontourai/station-sdk/engine-sign-in';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { openExternalLink } from '../../platform/openExternalLink';
import { Button } from '../Button';
import { TerminalPanel } from '../coding-layout/TerminalPanel';
import { hostActionCopy, hostLabel } from '../host-action/host-action-copy';
import { LazyBoundary } from '../LazyBoundary';
import { PageSection } from '../PageSection';
import { StatusChip } from '../StatusChip';
import { AttachedNotice, SkeletonBlock } from '../state';
import { EngineHostAuthSection } from './EngineHostAuthSection';
import {
  describeEngineSignInFailure,
  signInRunningAt,
} from './engineSignInFailure';
import './EngineSignInPanel.css';

const loadSignOutConfirmation = () =>
  import('../modals/ConfirmModal').then(({ ConfirmModal }) => ({
    default: ConfirmModal,
  }));

const STATE_LABEL: Record<EngineSignInView['status']['state'], string> = {
  authenticated: 'Signed in',
  unauthenticated: 'Not signed in',
  unknown: 'Not checked',
};

/** The pill's tone: green only for a sign-in that is there; the rest is neither good nor bad. */
const STATE_TONE: Record<
  EngineSignInView['status']['state'],
  'positive' | 'neutral'
> = {
  authenticated: 'positive',
  unauthenticated: 'neutral',
  unknown: 'neutral',
};

/**
 * " at 10:41" for today; " on 30 Nov at 10:41" for an earlier day. An earlier
 * answer is shown however old it is, and a bare time would read as today.
 */
function whenPhrase(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const time = date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  if (date.toDateString() === new Date().toDateString()) return ` at ${time}`;
  const day = date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });
  return ` on ${day} at ${time}`;
}

/** Why the status reads as it does, in the person's words. */
function statusDetail(view: EngineSignInView, engineOff: boolean): string {
  const { status, engineName } = view;
  const at = whenPhrase(status.observedAt);
  switch (status.source) {
    case 'status-command':
      return `${engineName}'s own status check said so${at}.`;
    case 'refusal':
      return `${engineName} refused a chat because it needs a sign-in${at ? ` (${at.trim()})` : ''}.`;
    case 'sign-in':
      return `${engineName} reported the sign-in from Station as complete${at}.`;
    case 'station-vault':
      return `Station keeps ${engineName}'s sign-in itself.`;
    default:
      if (!status.checkable)
        return `${engineName} has no sign-in check Station can run. A chat will say if it needs a sign-in.`;
      // Off: Station has not asked, which is not the same as not being able to tell.
      return engineOff
        ? `${engineName} is off, so Station has not checked its sign-in. Check sign-in checks it now.`
        : `Station could not tell whether ${engineName} is signed in.`;
  }
}

function TermsNote({
  notice,
}: {
  notice: NonNullable<EngineSignInMethod['termsNotice']>;
}) {
  return (
    <small className="engine-sign-in__terms">
      {`This sign-in can use a subscription from ${notice.provider}. ${notice.provider}'s terms may restrict using a subscription login in tools other than its own. `}
      <Button
        size="sm"
        variant="secondary"
        onClick={() => void openExternalLink(notice.termsUrl)}
      >
        Read {notice.provider}'s terms
      </Button>
    </small>
  );
}

function AttemptView({
  attempt,
  engineName,
  onCancel,
  cancelling,
  statusKnown,
}: {
  attempt: EngineSignInAttempt;
  statusKnown: boolean;
  engineName: string;
  onCancel: () => void;
  cancelling: boolean;
}) {
  const signOut = attempt.operation === 'sign-out';
  if (attempt.state !== 'running') {
    const text =
      attempt.state === 'succeeded'
        ? signOut
          ? `Signed out of ${engineName}.`
          : `${engineName} finished signing in.`
        : attempt.state === 'cancelled'
          ? signOut
            ? 'Sign-out cancelled.'
            : 'The sign-in was cancelled.'
          : attempt.state === 'timed-out'
            ? signOut
              ? 'Sign-out took too long and was stopped.'
              : 'The sign-in took too long and was stopped.'
            : (attempt.message ??
              (signOut
                ? 'Sign-out did not finish.'
                : 'The sign-in did not finish.'));
    return (
      <p
        className={
          attempt.state === 'succeeded' && statusKnown
            ? 'sr-only'
            : 'engine-sign-in__attempt'
        }
        role={attempt.state === 'succeeded' ? 'status' : 'alert'}
      >
        {text}
      </p>
    );
  }
  return (
    <div className="engine-sign-in__attempt" role="status" aria-live="polite">
      {attempt.kind === 'terminal' && attempt.terminal ? (
        <>
          <span>
            {signOut
              ? `Signing out of ${engineName}…`
              : 'Finish in the terminal below.'}
          </span>
          <div className="engine-sign-in__terminal">
            {attempt.terminal.projectId && attempt.terminal.bindingKey ? (
              // The server started this session; the view attaches by id.
              <TerminalPanel
                projectSlug={attempt.terminal.projectSlug}
                target={{
                  projectId: attempt.terminal.projectId,
                  bindingKey: attempt.terminal.bindingKey,
                }}
                terminalId={attempt.terminal.terminalId}
                workingDir="~"
                attachOnly
                isActive
              />
            ) : (
              <p role="alert">Update this Station to sign in from here.</p>
            )}
          </div>
        </>
      ) : (
        <span>
          {signOut
            ? `Signing out of ${engineName}…`
            : `Waiting for ${engineName} to finish signing in.`}
        </span>
      )}
      {(attempt.links ?? []).map((link) => (
        <span key={link} className="engine-sign-in__link">
          <code>{link}</code>
          <Button size="sm" onClick={() => void openExternalLink(link)}>
            Open link
          </Button>
        </span>
      ))}
      <Button size="sm" onClick={onCancel} pending={cancelling}>
        {signOut ? 'Cancel sign-out' : 'Cancel sign-in'}
      </Button>
    </div>
  );
}

function CredentialField({
  name,
  configured,
  disabled,
  pending,
  onSave,
  onClear,
}: {
  name: string;
  configured: boolean;
  disabled: boolean;
  pending: boolean;
  onSave: (value: string) => void;
  onClear: () => void;
}) {
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState(!configured);
  useEffect(() => setEditing(!configured), [configured]);
  const id = `engine-key-${name}`;
  if (!editing)
    return (
      <div className="engine-sign-in__key">
        <span>
          <code>{name}</code> is saved.
        </span>
        <Button size="sm" disabled={disabled} onClick={() => setEditing(true)}>
          Replace
        </Button>
        <Button
          size="sm"
          variant="danger"
          disabled={disabled}
          pending={pending}
          onClick={onClear}
        >
          Remove
        </Button>
      </div>
    );
  return (
    <form
      className="engine-sign-in__key"
      onSubmit={(event) => {
        event.preventDefault();
        if (!value.trim()) return;
        onSave(value);
        setValue('');
      }}
    >
      <label htmlFor={id}>
        <code>{name}</code>
      </label>
      <input
        id={id}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        disabled={disabled}
        onChange={(event) => setValue(event.target.value)}
      />
      <Button
        type="submit"
        size="sm"
        disabled={disabled || !value.trim()}
        pending={pending}
      >
        Save key
      </Button>
    </form>
  );
}

/**
 * An engine's sign-in: what Station knows about it, and the ways the engine
 * itself offers to sign in. Everything shown comes from the server; the
 * client sends only a method id or a key value, never what to run.
 */
export function EngineSignInPanel({
  connectionId,
  onSignedIn,
  engineOn = true,
  repairedByPage = false,
  variant = 'card',
}: {
  connectionId: string;
  /** After a sign-in finishes, e.g. to check the engine again. */
  onSignedIn?: () => void;
  /**
   * `card` is the panel's own bordered card (Home's first run, a setup
   * result). `section` is a page's own titled section: no border, padding or
   * margin of its own, with the state as a pill in the section's header.
   */
  variant?: 'card' | 'section';
  /**
   * False for an engine that is turned off. A check runs the engine's
   * program, so nothing here runs it on its own then (not on open, not for an
   * earlier finished sign-in), and no sign-in or key can be started: only the
   * person's "Check sign-in" runs it.
   */
  engineOn?: boolean;
  /**
   * The page already offers the check that repairs this engine ("Connect
   * again"), so this panel does not offer a second one beside it.
   */
  repairedByPage?: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  if (!scope) return null;
  return (
    <ScopedEngineSignInPanel
      key={JSON.stringify([scope.apiBase, scope.authorityKey, connectionId])}
      connectionId={connectionId}
      scope={scope}
      onSignedIn={onSignedIn}
      engineOn={engineOn}
      repairedByPage={repairedByPage}
      variant={variant}
    />
  );
}

function ScopedEngineSignInPanel({
  connectionId,
  scope,
  onSignedIn,
  engineOn,
  repairedByPage,
  variant,
}: {
  connectionId: string;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  onSignedIn?: () => void;
  engineOn: boolean;
  repairedByPage: boolean;
  variant: 'card' | 'section';
}) {
  const presentation = useDevicePresentation();
  const { navigate } = useNavigationActions();
  const view = useEngineSignInQuery(connectionId, scope, true);
  const signInAllowed = view.data?.allowed.signIn === true;
  // Starting a sign-in or saving a key needs the engine on and the device
  // allowed; a device that is not allowed still gets its own explanation.
  const canStart = signInAllowed && engineOn;
  // An engine that is off keeps the one read of an earlier attempt and never
  // polls it; "Check sign-in" is how a person asks for its status then.
  const attempt = useEngineSignInAttemptQuery(
    connectionId,
    scope,
    signInAllowed,
    engineOn,
  );
  const check = useEngineSignInCheckMutation(connectionId, scope);
  const signIn = useEngineSignInMutation(connectionId, scope);
  const credential = useEngineCredentialMutation(connectionId, scope);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  // Read the engine's sign-in methods once if this Station has not yet, for a
  // caller that allows it (see `engineOn`).
  const autoChecked = useRef(false);
  useEffect(() => {
    if (
      autoChecked.current ||
      !engineOn ||
      !view.data ||
      view.data.methods ||
      view.data.methodsError ||
      // Station signs this engine in itself: it has no methods to read.
      view.data.hostAuth?.status
    )
      return;
    autoChecked.current = true;
    check.mutate();
  }, [view.data, check, engineOn]);

  // A finished sign-in changes the status; read it again once. An engine that
  // is off runs nothing for an earlier finished attempt: it is left unhandled,
  // so turning the engine on handles it then.
  const current = attempt.data ?? null;
  const finishedId = useRef<string | null>(null);
  useEffect(() => {
    if (!engineOn || !current || current.state === 'running') return;
    if (finishedId.current === current.id) return;
    finishedId.current = current.id;
    if (current.state === 'succeeded') {
      check.mutate();
      if (current.operation !== 'sign-out') onSignedIn?.();
    }
  }, [current, check, onSignedIn, engineOn]);

  // Another window has this sign-in running: it is shown, not the refusal, and
  // the refusal doesn't come back once it has ended.
  const startOvertaken =
    current?.state === 'running' &&
    signIn.isError &&
    signIn.variables?.kind !== 'cancel';
  const forgetRefusal = signIn.reset;
  useEffect(() => {
    if (startOvertaken) forgetRefusal();
  }, [startOvertaken, forgetRefusal]);

  useBackgroundStatusReconciliation({
    active: Boolean(
      view.data &&
        view.data.status.state !== 'authenticated' &&
        !view.isFetching &&
        !check.isPending &&
        current?.state !== 'running',
    ),
    resetKey: `${scope.apiBase}:${scope.authorityKey}:${connectionId}`,
    initialDelayMs: null,
    recheckOnFocus: true,
    recheckOnVisible: true,
    recheckOnOnline: false,
    eventDebounceMs: 1_500,
    check: async () => {
      const fresh = await view.refetch();
      return fresh.data?.status.state === 'authenticated'
        ? 'settled'
        : 'pending';
    },
  });

  // The panel's frame: its own card, or a titled section of the page.
  const frame = (children: ReactNode, actions?: ReactNode) =>
    variant === 'section' ? (
      <PageSection
        className="engine-sign-in-section"
        title="Sign-in"
        headingAs="h2"
        actions={actions}
      >
        <div className="engine-sign-in engine-sign-in--section">{children}</div>
      </PageSection>
    ) : (
      <section className="engine-sign-in" aria-label="Sign-in">
        {children}
      </section>
    );
  if (view.isLoading)
    return frame(<SkeletonBlock count={2} label="Loading sign-in" />);
  if (view.isError || !view.data)
    return frame(
      <p role="alert">
        Sign-in could not be read.{' '}
        <Button size="sm" onClick={() => void view.refetch()}>
          Retry
        </Button>
      </p>,
    );

  const data = view.data;
  const running = current?.state === 'running';
  const signOut = data.methods?.find(
    (method) => method.operation === 'sign-out',
  );
  const checking = engineOn && (running || signIn.isPending);
  const state = checking ? 'unknown' : data.status.state;
  const showMethods = !checking && state !== 'authenticated';
  // For a shared login the pill gives the result. Keep the next step, and
  // explain an uncertain, refused or last-known status as before.
  const sharedLoginKnown = signOut && engineOn && state !== 'unknown';
  const showDetail =
    !checking && (!sharedLoginKnown || data.status.source === 'refusal');
  const showLocation =
    !checking && (!sharedLoginKnown || state === 'authenticated');
  const statusLabel = checking
    ? 'Checking…'
    : signOut && state === 'unauthenticated'
      ? 'Signed out'
      : STATE_LABEL[state];
  const methods = (data.methods ?? []).filter(
    (method) => method.operation !== 'sign-out',
  );
  const signOutShown = state === 'authenticated' && signOut?.accountName;
  // A later check can supersede the last completed attempt.
  const superseded =
    current?.state === 'succeeded' &&
    (current.operation === 'sign-out'
      ? state === 'authenticated'
      : state === 'unauthenticated');
  const refusal = startOvertaken ? null : signIn.error;
  const elsewhere = signInRunningAt(refusal);
  // The option whose press was refused, while its button is there: the refusal
  // is said on it. Any other failure has its line under the panel.
  const pressed =
    signIn.variables && 'methodId' in signIn.variables
      ? signIn.variables.methodId
      : undefined;
  const refusedAt =
    refusal &&
    (showMethods
      ? methods.some((method) => method.id === pressed)
      : signOutShown && signOut?.id === pressed)
      ? pressed
      : undefined;
  const error = check.error || (refusedAt ? null : refusal) || credential.error;
  const refusalNotice = (methodId: string) =>
    methodId === refusedAt
      ? {
          tone: 'warning' as const,
          text: describeEngineSignInFailure(refusal),
          ...(elsewhere && {
            action: {
              label: 'Show it',
              onClick: () =>
                navigate(`/customize/engines/${encodeURIComponent(elsewhere)}`),
            },
          }),
        }
      : null;
  // What became of an earlier try ends with the next press, refused or not.
  const showAttempt =
    running || (!signIn.isPending && !signIn.error && !superseded);
  const maySignOut =
    canStart && data.allowed.terminal && !running && !signIn.isPending;
  const paired = presentation?.deviceClass === 'paired';
  const terminalHint =
    data.allowed.terminal && presentation
      ? hostActionCopy('engine-sign-in-terminal', presentation)
      : null;
  const shareTerminalHint =
    methods.length > 1 && methods.every((method) => method.kind === 'terminal');

  // An engine without a check still lists its sign-in options, and only those
  // can be read again: "Refresh" says so, "Check sign-in" would promise more.
  // Signed in, or signed in by Station itself, there is nothing to read.
  const { checkable } = data.status;
  const offersCheck =
    !repairedByPage &&
    (checkable ||
      Boolean(data.methodsError) ||
      (!data.hostAuth?.status && state !== 'authenticated'));
  const refreshesOptions = offersCheck && !checkable;
  // Match the account card when the panel manages a shared CLI login.
  const checkLabel = signOut || !checkable ? 'Refresh' : 'Check sign-in';
  const checkAgain = offersCheck && (
    <Button
      size="sm"
      className="engine-sign-in__check"
      disabled={checking}
      aria-hidden={checking || undefined}
      pending={check.isPending}
      onClick={() => check.mutate()}
    >
      {checkLabel}
    </Button>
  );
  const sectionActions = (
    <>
      <StatusChip tone={STATE_TONE[state]}>{statusLabel}</StatusChip>
      {checkAgain}
    </>
  );

  return frame(
    <>
      {variant === 'card' && (
        <div className="engine-sign-in__status">
          <h3>Sign-in</h3>
          <strong data-state={state}>{statusLabel}</strong>
          {checkAgain}
        </div>
      )}
      {showDetail && (
        <small>
          {statusDetail(data, !engineOn)}
          {refreshesOptions && ' Refresh updates its sign-in options.'}
        </small>
      )}
      {signOutShown && (
        <>
          <div className="engine-sign-in__sign-out">
            <Button
              size="sm"
              variant="secondary"
              disabled={!maySignOut}
              onClick={() => setConfirmSignOut(true)}
            >
              Sign out
            </Button>
            <AttachedNotice place="over" notice={refusalNotice(signOut.id)} />
          </div>
          {confirmSignOut && maySignOut && (
            <LazyBoundary
              load={loadSignOutConfirmation}
              surface={{
                id: 'engine-sign-out',
                label: 'sign-out confirmation',
              }}
              pending={
                <SkeletonBlock
                  count={1}
                  label="Loading sign-out confirmation"
                />
              }
              componentProps={{
                isOpen: true,
                title: `Sign out of ${signOut.accountName} on ${hostLabel(presentation)}?`,
                message: `Other programs that use ${signOut.accountName}’s sign-in are signed out, too.`,
                confirmLabel: 'Sign out',
                cancelLabel: 'Cancel',
                onCancel: () => setConfirmSignOut(false),
                onConfirm: () => {
                  setConfirmSignOut(false);
                  signIn.mutate({ kind: 'sign-out', methodId: signOut.id });
                },
              }}
            />
          )}
        </>
      )}
      {/* Where the engine keeps its sign-in; not said when Station keeps it. */}
      {showLocation &&
        presentation &&
        data.status.source !== 'station-vault' && (
          <small>{hostActionCopy('engine-sign-in', presentation)}</small>
        )}
      {!signInAllowed && (
        <small>
          Sign-in access is disabled for this device. The Station's operator can
          allow it from this device's access settings.
          <Button
            size="sm"
            onClick={() => navigate('/settings?view=devices&highlight=pairing')}
          >
            Device access
          </Button>
        </small>
      )}
      {signInAllowed && !engineOn && (
        <small>Turn this engine on to sign in or save a key.</small>
      )}
      {data.termsNotice && <TermsNote notice={data.termsNotice} />}

      {data.hostAuth && (
        <EngineHostAuthSection
          connectionId={connectionId}
          engineName={data.engineName}
          hostAuth={data.hostAuth}
          signInAllowed={signInAllowed}
          engineOn={engineOn}
          scope={scope}
          onSignedIn={() => {
            void view.refetch();
            onSignedIn?.();
          }}
        />
      )}

      {current && showAttempt && (
        <AttemptView
          attempt={current}
          statusKnown={state !== 'unknown'}
          engineName={data.engineName}
          cancelling={signIn.isPending}
          onCancel={() => signIn.mutate({ kind: 'cancel' })}
        />
      )}

      {showMethods && shareTerminalHint && terminalHint && (
        <small>{terminalHint}</small>
      )}
      {showMethods && methods.length > 0 && (
        <ul className="engine-sign-in__methods">
          {methods.map((method) => {
            const terminalBlocked =
              method.kind === 'terminal' && !data.allowed.terminal;
            return (
              <li key={method.id}>
                <AttachedNotice notice={refusalNotice(method.id)}>
                  <strong>{method.name}</strong>
                  {method.description && <small>{method.description}</small>}
                  {method.kind === 'terminal' &&
                    !shareTerminalHint &&
                    terminalHint && <small>{terminalHint}</small>}
                  {method.kind === 'agent' && presentation && (
                    <small>
                      {hostActionCopy('engine-sign-in-browser', presentation)}
                    </small>
                  )}
                  {terminalBlocked && signInAllowed && (
                    <small>
                      {paired && presentation
                        ? hostActionCopy('connection-sign-in', presentation)
                        : `This sign-in runs a command on ${hostLabel(presentation)}, which this device is not allowed to do.`}
                    </small>
                  )}
                  {method.termsNotice && (
                    <TermsNote notice={method.termsNotice} />
                  )}
                </AttachedNotice>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!canStart || terminalBlocked || running}
                  onClick={() =>
                    signIn.mutate({ kind: 'start', methodId: method.id })
                  }
                >
                  Sign in
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {data.methodsError && (
        <small role="alert">
          {data.engineName} didn't list its sign-in options. Choose{' '}
          {repairedByPage ? 'Connect again' : checkLabel} to ask once more.
        </small>
      )}
      {showMethods && methods.length === 0 && data.signInHint && (
        <small>{data.signInHint}</small>
      )}

      {data.credentials.length > 0 && (
        <div className="engine-sign-in__keys">
          <strong>API key</strong>
          {presentation && paired && (
            <small>{hostActionCopy('connection-api-key', presentation)}</small>
          )}
          {data.credentials.map((field) => (
            <CredentialField
              key={field.name}
              name={field.name}
              configured={field.configured}
              disabled={!canStart}
              pending={
                credential.isPending &&
                credential.variables?.name === field.name
              }
              onSave={(value) => credential.mutate({ name: field.name, value })}
              onClear={() =>
                credential.mutate({ name: field.name, value: null })
              }
            />
          ))}
          <small>
            Station keeps the key for this engine only and gives it to{' '}
            {data.engineName} when it starts. It is never shown again.
          </small>
        </div>
      )}
      {error && (
        <p role="alert" className="engine-sign-in__error">
          {describeEngineSignInFailure(error)}
        </p>
      )}
    </>,
    sectionActions,
  );
}
