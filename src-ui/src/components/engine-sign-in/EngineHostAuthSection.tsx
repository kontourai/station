import type {
  EngineHostAuthView,
  HostAuthLoginStart,
  ManagedInstallStateView,
} from '@kontourai/station-sdk/engine-sign-in';
import {
  useEngineHostAuthLoginMutation,
  useEngineHostAuthLoginQuery,
  useEngineHostAuthSignOutMutation,
  useManagedEngineInstallMutation,
} from '@kontourai/station-sdk/engine-sign-in';
import { useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { openExternalLink } from '../../platform/openExternalLink';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

const INSTALL_FAILURE: Record<
  Extract<ManagedInstallStateView, { kind: 'failed' }>['reason'],
  string
> = {
  'manifest-digest-mismatch':
    'The published build does not match the one this Station pins, so nothing was installed.',
  'artifact-digest-mismatch':
    'A download did not match its pinned checksum, so nothing was installed.',
  'artifact-size-mismatch':
    'A download was not the pinned size, so nothing was installed.',
  'unsafe-entry-name':
    'An archive had a file Station will not unpack, so nothing was installed.',
  'tree-verification-failed':
    'The unpacked files did not check out, so nothing was installed.',
  'runtime-refused':
    'This build needs a runtime Station does not run engines on.',
  'download-failed': 'The download did not finish.',
  'consent-required': 'Installing needs your go-ahead.',
};

function megabytes(bytes: number | undefined): string {
  return bytes === undefined ? '?' : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function InstallBlock({
  engineName,
  install,
  allowed,
  engineOn,
  connectionId,
  scope,
}: {
  engineName: string;
  install: NonNullable<EngineHostAuthView['install']>;
  allowed: boolean;
  engineOn: boolean;
  connectionId: string;
  scope: Scope;
}) {
  const mutation = useManagedEngineInstallMutation(connectionId, scope);
  const { state } = install;
  if (state.kind === 'installed')
    return <small>{`${engineName} ${state.version} is installed.`}</small>;
  if (state.kind === 'unsupported-platform')
    return (
      <small>{`${engineName} has no build for this computer (${state.platform}).`}</small>
    );
  if (state.kind === 'installing')
    return (
      <small role="status" aria-live="polite">
        {state.totalBytes
          ? `Installing Kiro · ${megabytes(state.receivedBytes)} of ${megabytes(state.totalBytes)}`
          : 'Installing Kiro…'}
      </small>
    );
  return (
    <div className="engine-sign-in__keys">
      <strong>Install the Kiro engine</strong>
      {state.kind === 'failed' && (
        <small role="alert">
          {INSTALL_FAILURE[state.reason]}
          {state.detail ? ` ${state.detail}` : ''}
        </small>
      )}
      <small>
        Station downloads and verifies the engine on this computer. You'll
        connect your account next.
      </small>
      {!allowed && (
        <small>This device is not allowed to install engines.</small>
      )}
      {allowed && !engineOn && (
        <small>Turn this engine on to install it.</small>
      )}
      <div className="engine-sign-in__key">
        <Button
          size="sm"
          variant="primary"
          disabled={!allowed || !engineOn}
          pending={mutation.isPending}
          onClick={() => mutation.mutate({ consent: true })}
        >
          {state.kind === 'failed' ? 'Retry installation' : 'Install Kiro'}
        </Button>
      </div>
      {mutation.error && (
        <small role="alert">
          {describeStationFailure(mutation.error).body}
        </small>
      )}
    </div>
  );
}

type HostAuthIdentityChoice = EngineHostAuthView['identities'][number];

const IDENTITY_LABEL: Record<HostAuthIdentityChoice, string> = {
  'builder-id': 'AWS Builder ID',
  'identity-center': 'IAM Identity Center',
  social: 'Google or GitHub',
};

const IDENTITY_DETAIL: Record<HostAuthIdentityChoice, string> = {
  'builder-id': 'Use a verification code on any device',
  'identity-center': 'Use your organization’s AWS start URL',
  social: 'Use a browser on the Station computer',
};

const SOCIAL_PROVIDER_LABEL: Record<string, string> = {
  google: 'Google',
  github: 'GitHub',
};

function signedInLabel(
  identity: NonNullable<NonNullable<EngineHostAuthView['status']>['identity']>,
): string {
  if (identity.kind === 'identity-center')
    return `Signed in with IAM Identity Center (${identity.startUrl ?? ''}, ${identity.region ?? ''}).`;
  if (identity.kind === 'social')
    return `Signed in with ${SOCIAL_PROVIDER_LABEL[identity.provider ?? ''] ?? 'Google or GitHub'}.`;
  return 'Signed in with AWS Builder ID.';
}

function CopyDeviceCode({ code }: { code: string }) {
  const [feedback, setFeedback] = useState('');
  return (
    <>
      <Button
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setFeedback('Copied');
          } catch {
            setFeedback('Select and copy the code manually.');
          }
        }}
      >
        Copy code
      </Button>
      <small role="status">{feedback}</small>
    </>
  );
}

function LoginProgress({
  login,
  onCancel,
  cancelling,
}: {
  login: HostAuthLoginStart;
  onCancel: () => void;
  cancelling: boolean;
}) {
  const verificationUri = login.verificationUri;
  if (login.phase === 'failed')
    return (
      <p className="engine-sign-in__attempt" role="alert">
        {`The sign-in did not finish.${login.reason ? ` ${login.reason}` : ''}`}
      </p>
    );
  if (login.phase === 'cancelled')
    return (
      <p className="engine-sign-in__attempt" role="status">
        The sign-in was cancelled.
      </p>
    );
  if (login.phase === 'completed')
    return (
      <p className="engine-sign-in__attempt" role="status">
        Signed in.
      </p>
    );
  return (
    <div className="engine-sign-in__attempt" role="status" aria-live="polite">
      {login.phase === 'awaiting-approval' && login.userCode ? (
        <>
          <strong>Approve sign-in on any device</strong>
          <span>Open the verification page and enter this code.</span>
          <div className="engine-sign-in__link">
            <code>{login.userCode}</code>
            <CopyDeviceCode code={login.userCode} key={login.userCode} />
          </div>
          {verificationUri && (
            <div>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void openExternalLink(verificationUri)}
              >
                Open verification page
              </Button>
            </div>
          )}
          <small>Waiting for approval…</small>
        </>
      ) : login.phase === 'awaiting-approval' && login.authorizationUrl ? (
        <>
          <span>
            Finish signing in to Kiro in the browser on this computer.
          </span>
          <span className="engine-sign-in__link">
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                void openExternalLink(login.authorizationUrl as string)
              }
            >
              Open sign-in page
            </Button>
          </span>
        </>
      ) : (
        <span>
          {login.phase === 'verifying'
            ? 'Checking the sign-in.'
            : 'Starting the sign-in.'}
        </span>
      )}
      <Button size="sm" onClick={onCancel} pending={cancelling}>
        Cancel sign-in
      </Button>
    </div>
  );
}

/**
 * Sign-in and install for an engine Station signs in itself (the engine
 * delegates its credential to the host). Shows the device code and link, the
 * vault's state and sign-out, and the install with consent and progress.
 * Station never shows or sends a token.
 */
export function EngineHostAuthSection({
  connectionId,
  engineName,
  hostAuth,
  signInAllowed,
  engineOn,
  scope,
  onSignedIn,
}: {
  connectionId: string;
  engineName: string;
  hostAuth: EngineHostAuthView;
  signInAllowed: boolean;
  /** False for a turned-off engine: no new sign-in or install starts. */
  engineOn: boolean;
  scope: Scope;
  onSignedIn: () => void;
}) {
  const owned = hostAuth.status !== undefined;
  const login = useEngineHostAuthLoginQuery(
    connectionId,
    scope,
    owned && signInAllowed,
  );
  const loginMutation = useEngineHostAuthLoginMutation(connectionId, scope);
  const signOut = useEngineHostAuthSignOutMutation(connectionId, scope);
  const [identity, setIdentity] =
    useState<HostAuthIdentityChoice>('builder-id');
  const [startUrl, setStartUrl] = useState('');
  const [region, setRegion] = useState('us-east-1');

  const current = login.data ?? null;
  const completedAt = useRef<string | null>(null);
  useEffect(() => {
    // A turned-off engine reconnects for nothing, not even an earlier login.
    if (!engineOn || current?.phase !== 'completed') return;
    if (completedAt.current === current.startedAt) return;
    completedAt.current = current.startedAt;
    onSignedIn();
  }, [current, onSignedIn, engineOn]);

  const running =
    current?.phase === 'starting' ||
    current?.phase === 'awaiting-approval' ||
    current?.phase === 'verifying';
  const status = hostAuth.status;
  const installed =
    !hostAuth.install || hostAuth.install.state.kind === 'installed';
  const error = loginMutation.error || signOut.error;
  const canStart =
    signInAllowed &&
    installed &&
    engineOn &&
    !running &&
    hostAuth.policy === 'allowed' &&
    hostAuth.identities.includes(identity) &&
    (identity !== 'identity-center' ||
      (startUrl.trim() !== '' && region.trim() !== ''));

  return (
    <div className="engine-sign-in__keys">
      {hostAuth.install && (
        <InstallBlock
          engineName={engineName}
          install={hostAuth.install}
          allowed={hostAuth.allowed.install}
          engineOn={engineOn}
          connectionId={connectionId}
          scope={scope}
        />
      )}
      {status && installed && (
        <>
          <strong>Kiro account</strong>
          {hostAuth.policy === 'off' && (
            <small role="alert">
              Your organization's policy stops Station giving engines a sign-in.
            </small>
          )}
          {status.state === 'signed-in' && status.identity && (
            <div className="engine-sign-in__key">
              <span>{signedInLabel(status.identity)}</span>
              <Button
                size="sm"
                variant="danger"
                disabled={!signInAllowed}
                pending={signOut.isPending}
                onClick={() => signOut.mutate()}
              >
                Sign out
              </Button>
            </div>
          )}
          {status.state === 'refresh-rejected' && (
            <small role="alert">
              Kiro no longer accepts the saved sign-in. Sign in again.
            </small>
          )}
          {current &&
            (current.phase !== 'completed' || status.state !== 'signed-in') && (
              <LoginProgress
                login={current}
                cancelling={
                  loginMutation.isPending &&
                  loginMutation.variables?.kind === 'cancel'
                }
                onCancel={() => loginMutation.mutate({ kind: 'cancel' })}
              />
            )}
          {status.state !== 'signed-in' && !running && (
            <form
              className="engine-sign-in__key"
              onSubmit={(event) => {
                event.preventDefault();
                if (!canStart) return;
                loginMutation.mutate({
                  kind: 'start',
                  request:
                    identity === 'identity-center'
                      ? {
                          identity: 'identity-center',
                          startUrl: startUrl.trim(),
                          region: region.trim(),
                        }
                      : { identity },
                });
              }}
            >
              <fieldset className="engine-sign-in__providers">
                <legend>Choose a sign-in provider</legend>
                {hostAuth.identities.map((choice) => (
                  <label key={choice}>
                    <input
                      type="radio"
                      name={`host-auth-identity-${connectionId}`}
                      checked={identity === choice}
                      disabled={!signInAllowed || !engineOn}
                      onChange={() => setIdentity(choice)}
                    />
                    <span>
                      <strong>{IDENTITY_LABEL[choice]}</strong>
                      <small>{IDENTITY_DETAIL[choice]}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
              {identity === 'identity-center' && (
                <>
                  <input
                    aria-label="Start URL"
                    placeholder="https://your-company.awsapps.com/start"
                    value={startUrl}
                    disabled={!signInAllowed || running}
                    onChange={(event) => setStartUrl(event.target.value)}
                  />
                  <input
                    aria-label="Region"
                    placeholder="us-east-1"
                    value={region}
                    disabled={!signInAllowed || running}
                    onChange={(event) => setRegion(event.target.value)}
                  />
                </>
              )}
              <Button
                type="submit"
                size="sm"
                variant="primary"
                disabled={!canStart}
                pending={
                  loginMutation.isPending &&
                  loginMutation.variables?.kind === 'start'
                }
              >
                {current?.phase === 'failed' ? 'Try again' : 'Continue'}
              </Button>
            </form>
          )}
          {status.state !== 'signed-in' &&
            !running &&
            hostAuth.socialSignIn === 'needs-browser-on-host' && (
              <small>
                Google and GitHub sign-in needs a browser on the computer
                Station runs on.
              </small>
            )}
        </>
      )}
      {error && (
        <small role="alert">{describeStationFailure(error).body}</small>
      )}
    </div>
  );
}
