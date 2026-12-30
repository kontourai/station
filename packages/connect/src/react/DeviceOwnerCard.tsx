import type {
  LoginOwnerAnswer,
  PairedDevice,
} from '@kontourai/station-contracts/environment-security';
import { ownLoginWarning } from '@kontourai/station-contracts/pairing-login-copy';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  asksWhoseBeforeDeleting,
  type OwnerDecision,
  stillUsedBy,
} from '../core/deviceOwnerRequests';
import './ConnectionManagerModal.css';
import './DeviceOwnerCard.css';

export {
  answerDeviceOwner,
  answerSignIn,
  asksWhoseBeforeDeleting,
  checkStationLogin,
  removeSignInName,
  shownAsQuestionOnly,
  waitingForOwner,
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

/**
 * How a device connected with a code came, in the words of both places that
 * ask about it. No sign-in is on record for it; if it was last used over
 * Tailscale, that is what a person recognises it by.
 */
export const connectedWithCode = (lastUsedOverTailscale: boolean) =>
  lastUsedOverTailscale
    ? 'Connected with a code, last used over Tailscale.'
    : 'Connected with a code, no sign-in.';

/** The second question before "This is my device" for one without a sign-in. */
export const confirmOwnDevice = (name: string) =>
  `Only if “${name}” is your own device. It will act as you, the Station owner, with the access it has now.`;

export const confirmDeviceLogin = (login: string) =>
  `Choose “This is my device” only ${loginConsequence(login)}`;

const loginConsequence = (login: string) =>
  `if ${login} is your own. Everything under it will act as you, the Station owner, and can run commands on Station’s computer.`;

// One sentence for the page and the terminal.
export { ownLoginWarning };

interface LoginActions {
  devices: readonly PairedDevice[];
  busy: boolean;
  onAnswer: (login: string, decision: OwnerDecision) => void;
  onRemove: (device: PairedDevice) => void;
  /** Takes the name of an answered sign-in out that nothing uses any more. */
  onRemoveName: (login: string) => void;
  confirmRemovalInline?: boolean;
  failed?: FailedOwnerAnswer;
  onDismiss: () => void;
}

type OwnerChoice = OwnerDecision | 'remove';

export interface FailedOwnerAnswer {
  id: string;
  decision?: OwnerChoice;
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
  needsConfirmation: (choice: OwnerChoice) => boolean,
) {
  const id = useId();
  const [confirming, setConfirming] = useState<OwnerChoice | null>(() => {
    const choice = failed?.decision;
    return choice && needsConfirmation(choice) ? choice : null;
  });
  return {
    confirming,
    confirm(next: OwnerChoice | null) {
      if (failed) onDismiss();
      setConfirming(next);
    },
    description: (choice: OwnerChoice) =>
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
  onRemoveName,
  confirmRemovalInline,
}: LoginActions & { answer: LoginOwnerAnswer }) {
  const { login, decision, ownLogin, preparedDeviceIds, usedBy } = answer;
  const needsConfirmation = (next: OwnerChoice) => next !== 'mine' || !ownLogin;
  const {
    confirming: asked,
    confirm,
    description,
    notice,
  } = useOwnerAnswer(
    failed?.id === login ? failed : undefined,
    onDismiss,
    needsConfirmation,
  );
  const stillUsed = usedBy && stillUsedBy(usedBy);
  const confirming = asked === 'remove' && stillUsed ? null : asked;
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
        {stillUsed && !confirming && (
          <p className="station-connect-row__meta">{stillUsed}</p>
        )}
        {confirming === 'remove' && (
          <p className="station-connect-row__meta">
            The name goes.
            {decision === 'keep' &&
              ' Station still knows that somebody else was here.'}
          </p>
        )}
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
        {usedBy && !stillUsed && (!confirming || confirming === 'remove') && (
          <button
            type="button"
            className="station-connect-btn station-connect-btn--secondary"
            disabled={busy}
            aria-label={`Remove the name ${login}`}
            aria-describedby={description('remove')}
            onClick={() =>
              confirming ? onRemoveName(login) : confirm('remove')
            }
          >
            {confirming ? 'Yes, remove it' : 'Remove'}
          </button>
        )}
        {decision !== 'keep' && !['mine', 'remove'].includes(confirming!) && (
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
        {decision !== 'mine' && !['keep', 'remove'].includes(confirming!) && (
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

const lowerFirst = (text: string) =>
  `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

/** What the owner's "mine" gives back; `automations` unknown: not counted. */
function givenBack(automations: number | undefined, done: boolean) {
  const chats = 'Its older chats are yours again';
  if (automations === 0) return chats;
  const which =
    automations === undefined
      ? 'its older automations'
      : automations === 1
        ? 'its automation'
        : `its ${automations} automations`;
  const verb = done
    ? 'started again'
    : automations === 1
      ? 'starts again'
      : 'start again';
  return `${chats} and ${which} ${verb}`;
}

function TakeBack({
  device,
  busy,
  failed,
  onDismiss,
  onMine,
}: {
  device: PairedDevice;
  busy: boolean;
  failed?: FailedOwnerAnswer;
  onDismiss: () => void;
  onMine: () => void;
}) {
  const { description, notice } = useOwnerAnswer(
    failed?.id === device.id ? failed : undefined,
    onDismiss,
    () => false,
  );
  return (
    <div className="station-connect-footer">
      <button
        type="button"
        className="station-connect-btn station-connect-btn--secondary"
        disabled={busy}
        aria-label={`Take back: ${device.name}`}
        aria-describedby={description('mine')}
        onClick={onMine}
      >
        Take back
      </button>
      {notice}
    </div>
  );
}

/**
 * The way back for devices that were refused or removed before the owner said
 * whose they are. It never brings the device's access back.
 */
export function RemovedDevicesSection({
  devices,
  busy,
  failed,
  onDismiss,
  takenBack,
  heldAutomations,
  stillHeld,
  onMine,
}: {
  devices: readonly PairedDevice[];
  busy: boolean;
  failed?: FailedOwnerAnswer;
  onDismiss: () => void;
  /** Asked for here, with the number as it was then: afterwards none stands still. */
  takenBack: ReadonlyMap<string, number | undefined>;
  /** How many automations of this device stand still; undefined: not known. */
  heldAutomations: (device: PairedDevice) => number | undefined;
  /** What waits for the owner also after that, and where to go for it. */
  stillHeld?: ReactNode;
  onMine: (device: PairedDevice) => void;
}) {
  const shown = devices.filter(
    (device) =>
      asksWhoseBeforeDeleting(device) ||
      (device.revokedAt !== null && takenBack.has(device.id)),
  );
  if (shown.length === 0) return null;
  return (
    <section aria-label="Removed devices" className="station-connect-list">
      <strong className="station-connect-section-title">Removed</strong>
      {shown.map((device) => (
        <div
          key={device.id}
          className="station-connect-row station-connect-row--static station-connect-owner"
        >
          <div className="station-connect-row__body">
            <strong>{device.name}</strong>
            <p
              className="station-connect-row__meta"
              role={asksWhoseBeforeDeleting(device) ? undefined : 'status'}
            >
              {asksWhoseBeforeDeleting(device)
                ? `Removed ${new Date(device.revokedAt!).toLocaleDateString()}. If it was yours, ${lowerFirst(givenBack(heldAutomations(device), false))}.`
                : `Taken back. ${givenBack(takenBack.get(device.id), true)}. To use the device, connect it again.`}
            </p>
            {!asksWhoseBeforeDeleting(device) && stillHeld}
          </div>
          {asksWhoseBeforeDeleting(device) && (
            <TakeBack
              device={device}
              busy={busy}
              failed={failed}
              onDismiss={onDismiss}
              onMine={() => onMine(device)}
            />
          )}
        </div>
      ))}
    </section>
  );
}

/** What waits for the owner's answers besides the device they refuse. */
export interface WaitsAfterRefusal {
  devices?: boolean;
  automations?: boolean;
  tokens?: boolean;
}

/** The question at "Not mine": only what really waits is named. */
export function notMineQuestion(
  name: string,
  waits: WaitsAfterRefusal,
  /** Where “Take back” stands, seen from the question. */
  takeBack = ', under Removed',
) {
  const held = [
    waits.automations && 'older automations',
    waits.tokens && 'access tokens',
  ]
    .filter(Boolean)
    .join(' and ');
  const then = [
    waits.devices && 'asks you about your other devices',
    held && `holds ${held} until you confirm them`,
  ]
    .filter(Boolean)
    .join(', and ');
  return {
    title: `Is ${name} not yours?`,
    message: `It loses access right away. ${then ? `Station then ${then}. ` : ''}You can take this back later${takeBack}.`,
  };
}

function RemovePreparedDevice({
  label = 'Remove',
  description,
  question,
  device,
  busy,
  onRemove,
  confirmRemovalInline,
}: Pick<LoginActions, 'busy' | 'onRemove' | 'confirmRemovalInline'> & {
  device: PairedDevice;
  label?: string;
  description?: string;
  /** Asked instead of the plain removal's words. */
  question?: ReturnType<typeof notMineQuestion>;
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
    <fieldset className="station-connect-whose">
      <legend>{question?.title ?? `Remove ${device.name}?`}</legend>
      <p className="station-connect-row__meta">
        {question?.message ??
          `${device.name} loses access to this Station immediately. It can connect again later.`}
      </p>
      <div className="station-connect-footer">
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
          {question ? label : 'Remove'}
        </button>
      </div>
    </fieldset>
  );
}

/** Keep a person’s binding by default unless the host proved the login is its own. */
export function DeviceOwnerCard({
  device,
  busy,
  othersWait,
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
  /** Other devices wait for an answer, too. */
  othersWait?: boolean;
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
    (choice) =>
      choice === 'mine' ? !(login && proven) : choice === 'keep' && proven,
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
            {connectedWithCode(device.lastSeenFrom === 'tailnet')} Added{' '}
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
            {login ? confirmOtherLogin(login) : confirmOwnDevice(device.name)}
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
                question={notMineQuestion(
                  device.name,
                  { devices: othersWait },
                  ' in Manage Station › Devices with access, under Removed',
                )}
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
