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
import { useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { openExternalLink } from '../../platform/openExternalLink';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { TerminalPanel } from '../coding-layout/TerminalPanel';
import { hostActionCopy } from '../host-action/host-action-copy';
import { ConfirmModal } from '../modals/ConfirmModal';
import { SkeletonBlock } from '../state';
import { EngineHostAuthSection } from './EngineHostAuthSection';
import './EngineSignInPanel.css';

const STATE_LABEL: Record<EngineSignInView['status']['state'], string> = {
  authenticated: 'Signed in',
  unauthenticated: 'Not signed in',
  unknown: 'Not checked',
};

function when(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString();
}

/** Why the status reads as it does, in the person's words. */
function statusDetail(view: EngineSignInView): string {
  const { status, engineName } = view;
  const at = when(status.observedAt);
  switch (status.source) {
    case 'status-command':
      return `${engineName}'s own status check said so${at ? ` at ${at}` : ''}.`;
    case 'refusal':
      return `${engineName} refused a chat because it needs a sign-in${at ? ` (${at})` : ''}.`;
    case 'sign-in':
      return `${engineName} reported the sign-in from Station as complete${at ? ` at ${at}` : ''}.`;
    case 'station-vault':
      return `Station keeps ${engineName}'s sign-in itself.`;
    default:
      return status.checkable
        ? `Station could not tell whether ${engineName} is signed in.`
        : `${engineName} has no sign-in check Station can run. A chat will say if it needs a sign-in.`;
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
}: {
  attempt: EngineSignInAttempt;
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
        className="engine-sign-in__attempt"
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
              : 'Finish signing in in the terminal below.'}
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
        <span>Waiting for {engineName} to finish signing in.</span>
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
}: {
  connectionId: string;
  /** After a sign-in finishes, e.g. to check the engine again. */
  onSignedIn?: () => void;
}) {
  const scope = useHostRequestAuthorityScope();
  if (!scope) return null;
  return (
    <ScopedEngineSignInPanel
      key={JSON.stringify([scope.apiBase, scope.authorityKey, connectionId])}
      connectionId={connectionId}
      scope={scope}
      onSignedIn={onSignedIn}
    />
  );
}

function ScopedEngineSignInPanel({
  connectionId,
  scope,
  onSignedIn,
}: {
  connectionId: string;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  onSignedIn?: () => void;
}) {
  const presentation = useDevicePresentation();
  const { navigate } = useNavigationActions();
  const view = useEngineSignInQuery(connectionId, scope, true);
  const signInAllowed = view.data?.allowed.signIn === true;
  const attempt = useEngineSignInAttemptQuery(
    connectionId,
    scope,
    signInAllowed,
  );
  const check = useEngineSignInCheckMutation(connectionId, scope);
  const signIn = useEngineSignInMutation(connectionId, scope);
  const credential = useEngineCredentialMutation(connectionId, scope);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  // Read the engine's sign-in methods once if this Station has not yet.
  const autoChecked = useRef(false);
  useEffect(() => {
    if (
      autoChecked.current ||
      !view.data ||
      view.data.methods ||
      view.data.methodsError ||
      // Station signs this engine in itself: it has no methods to read.
      view.data.hostAuth?.status
    )
      return;
    autoChecked.current = true;
    check.mutate();
  }, [view.data, check]);

  // A finished sign-in changes the status; read it again once.
  const current = attempt.data ?? null;
  const finishedId = useRef<string | null>(null);
  useEffect(() => {
    if (!current || current.state === 'running') return;
    if (finishedId.current === current.id) return;
    finishedId.current = current.id;
    if (current.state === 'succeeded') {
      check.mutate();
      if (current.operation !== 'sign-out') onSignedIn?.();
    }
  }, [current, check, onSignedIn]);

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

  if (view.isLoading)
    return (
      <section className="engine-sign-in" aria-label="Sign-in">
        <SkeletonBlock count={2} label="Loading sign-in" />
      </section>
    );
  if (view.isError || !view.data)
    return (
      <section className="engine-sign-in" aria-label="Sign-in">
        <p role="alert">
          Sign-in could not be read.{' '}
          <Button size="sm" onClick={() => void view.refetch()}>
            Retry
          </Button>
        </p>
      </section>
    );

  const data = view.data;
  const running = current?.state === 'running';
  const error = check.error || signIn.error || credential.error;
  const signOut = data.methods?.find(
    (method) => method.operation === 'sign-out',
  );
  const mustSignOut = Boolean(signOut && data.status.state === 'authenticated');
  const methods = (data.methods ?? []).filter(
    (method) => method.operation !== 'sign-out',
  );
  const paired = presentation?.deviceClass === 'paired';

  return (
    <section className="engine-sign-in" aria-label="Sign-in">
      <div className="engine-sign-in__status">
        <h3>Sign-in</h3>
        <strong data-state={data.status.state}>
          {STATE_LABEL[data.status.state]}
        </strong>
        <Button
          size="sm"
          pending={check.isPending}
          onClick={() => check.mutate()}
        >
          Check again
        </Button>
      </div>
      <small>{statusDetail(data)}</small>
      {mustSignOut && signOut && (
        <>
          <Button
            size="sm"
            disabled={!data.allowed.terminal || running || signIn.isPending}
            onClick={() => setConfirmSignOut(true)}
          >
            Sign out
          </Button>
          <ConfirmModal
            isOpen={confirmSignOut}
            title={`Sign out of ${data.engineName}?`}
            message="This signs out other connections that use the same login on this Station."
            confirmLabel="Sign out"
            cancelLabel="Cancel"
            onCancel={() => setConfirmSignOut(false)}
            onConfirm={() => {
              setConfirmSignOut(false);
              signIn.mutate({ kind: 'start', methodId: signOut.id });
            }}
          />
        </>
      )}

      {/* Where the engine keeps its sign-in; not said when Station keeps it. */}
      {presentation && data.status.source !== 'station-vault' && (
        <small>{hostActionCopy('engine-sign-in', presentation)}</small>
      )}
      {!signInAllowed && (
        <small>
          This device is not allowed to sign engines in. The Station's operator
          can allow it from this device's access settings.
          <Button
            size="sm"
            onClick={() => navigate('/settings?view=devices&highlight=pairing')}
          >
            Device access
          </Button>
        </small>
      )}
      {data.termsNotice && <TermsNote notice={data.termsNotice} />}

      {data.hostAuth && (
        <EngineHostAuthSection
          connectionId={connectionId}
          engineName={data.engineName}
          hostAuth={data.hostAuth}
          signInAllowed={signInAllowed}
          scope={scope}
          onSignedIn={() => {
            void view.refetch();
            onSignedIn?.();
          }}
        />
      )}

      {current && (
        <AttemptView
          attempt={current}
          engineName={data.engineName}
          cancelling={signIn.isPending}
          onCancel={() => signIn.mutate({ kind: 'cancel' })}
        />
      )}

      {!mustSignOut && methods.length > 0 && (
        <ul className="engine-sign-in__methods">
          {methods.map((method) => {
            const terminalBlocked =
              method.kind === 'terminal' && !data.allowed.terminal;
            return (
              <li key={method.id}>
                <div>
                  <strong>{method.name}</strong>
                  {method.description && <small>{method.description}</small>}
                  {method.kind === 'terminal' &&
                    !terminalBlocked &&
                    presentation && (
                      <small>
                        {hostActionCopy(
                          'engine-sign-in-terminal',
                          presentation,
                        )}
                      </small>
                    )}
                  {method.kind === 'agent' && presentation && (
                    <small>
                      {hostActionCopy('engine-sign-in-browser', presentation)}
                    </small>
                  )}
                  {terminalBlocked && signInAllowed && (
                    <small>
                      {paired && presentation
                        ? hostActionCopy('connection-sign-in', presentation)
                        : 'This sign-in runs a command on the computer Station runs on, which this device is not allowed to do.'}
                    </small>
                  )}
                  {method.termsNotice && (
                    <TermsNote notice={method.termsNotice} />
                  )}
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!signInAllowed || terminalBlocked || running}
                  pending={
                    signIn.isPending &&
                    signIn.variables?.kind === 'start' &&
                    signIn.variables.methodId === method.id
                  }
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
          {data.engineName} did not list its sign-in options:{' '}
          {data.methodsError}
        </small>
      )}
      {methods.length === 0 && data.signInHint && (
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
              disabled={!signInAllowed}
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
          {describeStationFailure(error).body}
        </p>
      )}
    </section>
  );
}
