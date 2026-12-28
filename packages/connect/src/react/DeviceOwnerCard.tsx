import type {
  LoginOwnerAnswer,
  PairedDevice,
} from '@kontourai/station-contracts/environment-security';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { OwnerDecision } from '../core/deviceOwnerRequests';
import './ConnectionManagerModal.css';
import './DeviceOwnerCard.css';

export {
  answerDeviceOwner,
  answerSignIn,
  checkStationLogin,
} from '../core/deviceOwnerRequests';

export function needsOwnerAnswer(device: PairedDevice) {
  return (
    device.viewerCanAnswerOwner === true &&
    device.ownerConfirmation !== undefined &&
    device.revokedAt === null
  );
}

export const OWNER_ANSWER_FAILURE =
  'Your answer wasn’t saved. Try again, or answer on the computer Station runs on.';

export const confirmOtherLogin = (login: string) =>
  `Only ${loginConsequence(login)}`;

export const confirmDeviceLogin = (login: string) =>
  `Choose “This is my device” only ${loginConsequence(login)}`;

const loginConsequence = (login: string) =>
  `if ${login} is your own. Everything under it will act as you, the Station owner, and can run commands on Station’s computer.`;

export const ownLoginWarning = (login: string) =>
  `${login} is the sign-in of Station’s computer. Your own phones under it stop working until you change this answer on that computer.`;

interface LoginActions {
  devices: readonly PairedDevice[];
  busy: boolean;
  onAnswer: (login: string, decision: OwnerDecision) => void;
  onRemove: (device: PairedDevice) => void;
  confirmRemovalInline?: boolean;
  failed?: FailedOwnerAnswer;
  onDismiss: () => void;
}

export interface FailedOwnerAnswer {
  id: string;
  decision?: OwnerDecision | 'remove';
  text?: string;
}

interface OwnerMessage {
  tone: 'success' | 'warning';
  text: string;
}

function OwnerNotice({
  id,
  message,
  onDismiss,
}: {
  id: string;
  message?: OwnerMessage;
  onDismiss: () => void;
}) {
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (message?.text) notice.current?.scrollIntoView?.({ block: 'nearest' });
  }, [message?.text]);
  return (
    <div
      ref={notice}
      className="station-connect-owner__notice"
      data-tone={message?.tone}
    >
      <span aria-hidden="true">
        {message && (message.tone === 'success' ? '✓' : '⚠')}
      </span>
      <span id={id} role="status">
        {message?.text}
      </span>
      {message && (
        <button type="button" aria-label="Dismiss" onClick={onDismiss}>
          ×
        </button>
      )}
    </div>
  );
}

function useOwnerAnswer(
  failed: FailedOwnerAnswer | undefined,
  onDismiss: () => void,
  needsConfirmation: (choice: OwnerDecision) => boolean,
) {
  const id = useId();
  const [confirming, setConfirming] = useState<OwnerDecision | null>(() => {
    const choice = failed?.decision;
    return choice && choice !== 'remove' && needsConfirmation(choice)
      ? choice
      : null;
  });
  return {
    confirming,
    confirm(next: OwnerDecision | null) {
      if (failed) onDismiss();
      setConfirming(next);
    },
    description: (choice: OwnerDecision | 'remove') =>
      failed?.decision === choice ? id : undefined,
    notice: (
      <OwnerNotice
        id={id}
        message={
          failed
            ? { tone: 'warning', text: failed.text ?? OWNER_ANSWER_FAILURE }
            : undefined
        }
        onDismiss={onDismiss}
      />
    ),
  };
}

/** The list may replace its cards while the check renews the inventory. */
export function useStationLoginCheck(check: () => Promise<string | null>) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<OwnerMessage>();
  async function retry() {
    setChecking(true);
    setMessage(undefined);
    try {
      const login = await check();
      setMessage({
        tone: login ? 'success' : 'warning',
        text: login
          ? `The sign-in on Station’s computer is ${login}.`
          : 'Tailscale hasn’t answered yet. Check that it’s running and signed in on Station’s computer, then try again in a few seconds.',
      });
    } catch {
      setMessage({
        tone: 'warning',
        text: 'Station couldn’t check this sign-in. Try again on the computer Station runs on.',
      });
    } finally {
      setChecking(false);
    }
  }
  return { checking, message, retry, dismiss: () => setMessage(undefined) };
}

function StationLogin({
  checking,
  message,
  retry,
  dismiss,
}: ReturnType<typeof useStationLoginCheck>) {
  const noticeId = useId();
  return (
    <div className="station-connect-row station-connect-row--static station-connect-owner">
      <div className="station-connect-row__body station-connect-owner__check">
        <p className="station-connect-row__meta">
          Station couldn’t read its computer’s Tailscale sign-in yet. Until
          then, phones with full access keep it, and phones with limited access
          wait.
        </p>
      </div>
      <div className="station-connect-footer">
        <button
          aria-describedby={message ? noticeId : undefined}
          className="station-connect-btn station-connect-btn--secondary"
          type="button"
          disabled={checking}
          onClick={() => void retry()}
        >
          {checking ? 'Checking…' : 'Check again'}
        </button>
        <OwnerNotice id={noticeId} message={message} onDismiss={dismiss} />
      </div>
    </div>
  );
}

export function LoginOwnerSection({
  answers,
  focus,
  stationLogin,
  check,
  ...actions
}: LoginActions & {
  answers?: readonly LoginOwnerAnswer[];
  focus?: boolean;
  stationLogin?: string | null;
  check: ReturnType<typeof useStationLoginCheck>;
}) {
  const section = useRef<HTMLElement>(null);
  const ready = !!answers?.length || stationLogin !== undefined;
  useEffect(() => {
    if (!focus || !ready) return;
    section.current?.focus();
    section.current?.scrollIntoView?.({ block: 'start' });
  }, [focus, ready]);
  if (!ready) return null;
  return (
    <section
      ref={section}
      tabIndex={-1}
      className="station-connect-list"
      aria-label="Tailscale sign-ins"
    >
      <strong className="station-connect-section-title">
        Tailscale sign-ins
      </strong>
      {stationLogin === null && <StationLogin {...check} />}
      {stationLogin && !answers?.some((answer) => answer.ownLogin) && (
        <p className="station-connect-row__meta">
          The sign-in on Station’s computer is <bdi>{stationLogin}</bdi>.
        </p>
      )}
      {answers?.map((answer) => (
        <LoginOwnerCard
          key={JSON.stringify([answer.login, answer.decision, answer.ownLogin])}
          answer={answer}
          {...actions}
        />
      ))}
    </section>
  );
}

function LoginOwnerCard({
  answer,
  devices,
  busy,
  failed,
  onDismiss,
  onAnswer,
  onRemove,
  confirmRemovalInline,
}: LoginActions & { answer: LoginOwnerAnswer }) {
  const { login, decision, ownLogin, preparedDeviceIds } = answer;
  const needsConfirmation = (next: OwnerDecision) =>
    next === 'keep' || !ownLogin;
  const { confirming, confirm, description, notice } = useOwnerAnswer(
    failed?.id === login ? failed : undefined,
    onDismiss,
    needsConfirmation,
  );
  const showReview =
    decision === 'keep' || (decision === 'mine' && confirming === 'keep');
  const prepared = showReview
    ? devices.filter(
        (device) =>
          device.revokedAt === null && preparedDeviceIds.includes(device.id),
      )
    : [];
  const choose = (next: OwnerDecision) => {
    if (confirming !== next && needsConfirmation(next)) {
      confirm(next);
      return;
    }
    onAnswer(login, next);
  };
  return (
    <div className="station-connect-row station-connect-row--static station-connect-owner">
      <div className="station-connect-row__body">
        <strong>
          <bdi>{login}</bdi>
        </strong>
        <p className="station-connect-row__meta">
          {decision === 'mine'
            ? 'It’s me'
            : decision === 'keep'
              ? 'Somebody else’s'
              : 'Not answered'}
          {ownLogin && ' · Sign-in on Station’s computer'}
        </p>
        {ownLogin && confirming === 'keep' && (
          <p className="station-connect-row__meta">{ownLoginWarning(login)}</p>
        )}
        {confirming === 'mine' && (
          <p className="station-connect-row__meta station-connect-row__meta--warning">
            {confirmOtherLogin(login)}
          </p>
        )}
        {confirming === 'keep' && decision === 'open' && (
          <p className="station-connect-row__meta">
            Its chats leave your list and its automations stop running.
          </p>
        )}
        {showReview && (
          <>
            <p className="station-connect-row__meta">
              {confirming === 'keep'
                ? 'It will no longer act as you. What it did until now stays: check your devices and automations.'
                : 'This sign-in doesn’t act as you. If it did before, what it did stays: check your devices and automations.'}
            </p>
            {prepared.length > 0 && (
              <>
                <p className="station-connect-row__meta">
                  Devices approved or given more access through this sign-in
                </p>
                <ul>
                  {prepared.map((device) => (
                    <li key={device.id}>
                      <bdi>{device.name}</bdi> ·{' '}
                      {device.issuedAt === undefined
                        ? 'Date added unknown'
                        : `Added ${new Date(device.issuedAt).toLocaleDateString()}`}{' '}
                      <RemovePreparedDevice
                        device={device}
                        busy={busy}
                        onRemove={onRemove}
                        confirmRemovalInline={confirmRemovalInline}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
            {decision === 'mine' && (
              <p className="station-connect-row__meta">
                Check your other devices too.
              </p>
            )}
          </>
        )}
      </div>
      <div className="station-connect-footer station-connect-owner__answers">
        {confirming && (
          <button
            type="button"
            className="station-connect-btn station-connect-btn--secondary"
            disabled={busy}
            onClick={() => confirm(null)}
          >
            Cancel
          </button>
        )}
        {decision !== 'keep' && confirming !== 'mine' && (
          <button
            type="button"
            className="station-connect-btn station-connect-btn--secondary"
            disabled={busy}
            aria-describedby={description('keep')}
            onClick={() => choose('keep')}
          >
            {confirming ? 'Yes, somebody else’s' : 'Somebody else’s'}
          </button>
        )}
        {decision !== 'mine' && confirming !== 'keep' && (
          <button
            type="button"
            className="station-connect-btn station-connect-btn--secondary"
            disabled={busy}
            aria-describedby={description('mine')}
            onClick={() => choose('mine')}
          >
            {confirming ? 'Yes, it’s me' : 'It’s me'}
          </button>
        )}
        {notice}
      </div>
    </div>
  );
}

function RemovePreparedDevice({
  label = 'Remove',
  description,
  device,
  busy,
  onRemove,
  confirmRemovalInline,
}: Pick<LoginActions, 'busy' | 'onRemove' | 'confirmRemovalInline'> & {
  device: PairedDevice;
  label?: string;
  description?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming)
    return (
      <button
        type="button"
        className="station-connect-btn station-connect-btn--secondary"
        disabled={busy}
        aria-describedby={description}
        onClick={() =>
          confirmRemovalInline ? setConfirming(true) : onRemove(device)
        }
      >
        {label}
      </button>
    );
  return (
    <fieldset className="station-connect-footer">
      <legend>{`Remove ${device.name}?`}</legend>
      <p>{`${device.name} loses access to this Station immediately. It can connect again later.`}</p>
      <button
        type="button"
        className="station-connect-btn station-connect-btn--secondary"
        disabled={busy}
        onClick={() => setConfirming(false)}
      >
        Cancel
      </button>
      <button
        type="button"
        className="station-connect-btn station-connect-btn--danger"
        disabled={busy}
        onClick={() => {
          setConfirming(false);
          onRemove(device);
        }}
      >
        Remove
      </button>
    </fieldset>
  );
}

/** Keep a person’s binding by default unless the host proved the login is its own. */
export function DeviceOwnerCard({
  device,
  busy,
  failed,
  onDismiss,
  destination,
  onAnswer,
  onRemove,
  confirmRemovalInline,
}: Pick<LoginActions, 'onRemove' | 'confirmRemovalInline'> & {
  device: PairedDevice;
  failed?: FailedOwnerAnswer;
  onDismiss: () => void;
  destination?: ReactNode;
  busy: boolean;
  onAnswer: (decision: OwnerDecision) => void;
}) {
  const login =
    device.principalBinding && !('kind' in device.principalBinding)
      ? device.principalBinding.subject
      : device.requester?.login;
  const approved = device.approvedBy;
  const keepLabel = `Keep as ${login ?? 'this person'}`;
  const proven = device.ownerHostLogin === true;
  const unconfirmed = device.ownerConfirmation === 'unconfirmed';
  const { confirming, confirm, description, notice } = useOwnerAnswer(
    failed?.id === device.id ? failed : undefined,
    onDismiss,
    (choice) => (choice === 'mine' ? !(login && proven) : proven),
  );
  const button = (
    label: string,
    primary: boolean,
    action: OwnerDecision | (() => void),
  ) => (
    <button
      aria-describedby={
        typeof action === 'string' ? description(action) : undefined
      }
      type="button"
      className={`station-connect-btn station-connect-btn--${primary ? 'primary' : 'secondary'}`}
      disabled={busy}
      onClick={typeof action === 'string' ? () => onAnswer(action) : action}
    >
      {label}
    </button>
  );
  return (
    <section
      className="station-connect-row station-connect-row--static station-connect-owner"
      aria-label={`Whose is ${device.name}?`}
    >
      <div className="station-connect-row__body">
        <strong>{device.name}</strong>
        {!login && unconfirmed && (
          <p className="station-connect-row__meta">
            Connected with a code, no sign-in. Added{' '}
            {new Date(device.issuedAt ?? device.createdAt).toLocaleDateString()}
            {approved?.kind === 'operator' &&
              ' · Approved by the Station owner'}
            {approved?.kind === 'device' && approved.deviceName && (
              <>
                {' '}
                · Approved by <bdi>{approved.deviceName}</bdi>
              </>
            )}
          </p>
        )}
        {login && (
          <p className="station-connect-row__meta">
            Came in as <bdi>{login}</bdi>. Your answer covers everything under
            this sign-in: devices, chats and automations.
          </p>
        )}
        <p className="station-connect-row__meta">
          {unconfirmed
            ? 'Until you confirm this device is yours, it can open none of your Projects or chats.'
            : proven
              ? 'This Station uses the same Tailscale sign-in, so choose “This is mine” if that’s you. If you choose “Keep as”, its chats leave your list.'
              : 'If this sign-in isn’t yours, choose “Keep as”. Its chats then leave your list.'}
        </p>
        {login && destination && (
          <p className="station-connect-row__meta">{destination}</p>
        )}
        {confirming === 'keep' && login && (
          <p className="station-connect-row__meta station-connect-row__meta--warning">
            {ownLoginWarning(login)}
          </p>
        )}
        {confirming === 'mine' && (
          <p className="station-connect-row__meta station-connect-row__meta--warning">
            {login
              ? confirmOtherLogin(login)
              : `Only if “${device.name}” is your own device. It will act as you, the Station owner, with the access it has now.`}
          </p>
        )}
      </div>
      <div className="station-connect-footer station-connect-owner__answers">
        {confirming === 'keep' ? (
          <>
            {button('Cancel', false, () => confirm(null))}
            {button('Yes, somebody else’s', false, 'keep')}
          </>
        ) : confirming === 'mine' ? (
          <>
            {button(
              login ? `Yes, ${login} is mine` : 'Yes, this device is mine',
              true,
              'mine',
            )}
            {button('Cancel', false, () => confirm(null))}
          </>
        ) : unconfirmed ? (
          <>
            {button(
              'This is my device',
              true,
              login && proven ? 'mine' : () => confirm('mine'),
            )}
            {!login && (
              <RemovePreparedDevice
                label="Not mine"
                description={description('remove')}
                device={device}
                busy={busy}
                onRemove={onRemove}
                confirmRemovalInline={confirmRemovalInline}
              />
            )}
          </>
        ) : proven ? (
          <>
            {button('This is mine', true, 'mine')}
            {button(keepLabel, false, () => confirm('keep'))}
          </>
        ) : (
          <>
            {button(keepLabel, true, 'keep')}
            {button('This is mine', false, () => confirm('mine'))}
          </>
        )}
        {notice}
      </div>
    </section>
  );
}
