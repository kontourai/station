import type { DevicePairingRequest } from '@kontourai/station-contracts/environment-security';
import { type ReactNode, type Ref, useEffect, useId, useState } from 'react';
import {
  primaryBtnStyle,
  secondaryBtnStyle,
} from '../connection-manager-modal/styles';
import { FieldError } from '../RequestedAccess';
import { SegmentedCodeField } from '../SegmentedCodeField';
import { DeviceAccessChoice } from './DeviceAccessChoice';
import '../AddPhone.css';

/** What the device may do, in one sentence, with the way to change it. */
export function DevicePowers({
  sentence,
  scope,
  within,
  busy,
  onChange,
}: {
  sentence: string;
  scope: string;
  within?: string;
  busy?: boolean;
  onChange?: (scope: string) => void | Promise<void>;
}) {
  const [changing, setChanging] = useState(false);
  if (changing && onChange)
    return (
      <DeviceAccessChoice
        scope={scope}
        within={within}
        busy={busy}
        onCancel={() => setChanging(false)}
        onSave={(next) =>
          void Promise.resolve(onChange(next)).then(() => setChanging(false))
        }
      />
    );
  return (
    <p className="add-phone__powers">
      {sentence}
      {onChange && (
        <>
          {' '}
          <button
            type="button"
            className="pairing-link-btn"
            disabled={busy}
            onClick={() => setChanging(true)}
          >
            Change
          </button>
        </>
      )}
    </p>
  );
}

/** Step two: the code, and nothing to decide before it. */
export function AddPhoneCode({
  scan,
  qr,
  address,
  code,
  waiting,
  powers,
  children,
}: {
  scan: ReactNode;
  qr: ReactNode;
  address: string;
  code: string;
  waiting: string;
  powers: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="add-phone add-phone--code">
      {scan}
      {qr}
      <p>
        or open <strong>{address}</strong> and type
        <code className="add-phone__code">
          {code.length === 10 ? `${code.slice(0, 5)} ${code.slice(5)}` : code}
        </code>
      </p>
      <p className="add-phone__waiting">
        <span className="add-phone__spinner" aria-hidden="true" />
        {waiting}
      </p>
      {powers}
      {children}
    </div>
  );
}

/** Step three takes the code's place by itself once a device asks with it. */
export function AddPhoneConfirm({
  request,
  value,
  error,
  busy,
  inputRef,
  onChange,
  onConnect,
  onNotMine,
  onAnother,
  nothingChosen = false,
  powers,
}: {
  request: DevicePairingRequest;
  value: string;
  error: string | null;
  busy: boolean;
  inputRef: Ref<HTMLInputElement>;
  onChange: (raw: string) => void;
  onConnect: () => void;
  onNotMine: () => void;
  /** Leaves this request waiting and goes on to the code. */
  onAnother?: () => void;
  /** It asked only for elevated access, and none is allowed yet. */
  nothingChosen?: boolean;
  powers: ReactNode;
}) {
  const id = useId();
  const approved = request.status !== 'pending';
  // The step came by itself, so the number can be typed at once.
  useEffect(() => {
    document.getElementById(id)?.focus();
  }, [id]);
  return (
    <form
      className="add-phone"
      aria-label="Is this yours?"
      onSubmit={(event) => {
        event.preventDefault();
        if (!approved) onConnect();
      }}
    >
      <h3>
        {approved ? `Connecting ${request.deviceName}…` : 'Is this yours?'}
      </h3>
      {approved ? (
        <p role="status" className="add-phone__waiting">
          <span className="add-phone__spinner" aria-hidden="true" />
          Waiting for {request.deviceName}
        </p>
      ) : (
        <>
          <label htmlFor={id}>
            Type the number <strong>{request.deviceName}</strong> shows.
          </label>
          <SegmentedCodeField
            length={6}
            groupAt={3}
            separator="gap"
            value={value}
            inputRef={inputRef}
            inputProps={{
              id,
              value,
              disabled: busy,
              inputMode: 'numeric',
              pattern: '[0-9]*',
              autoComplete: 'off',
              enterKeyHint: 'done',
              'aria-describedby': `${id}-help`,
              'aria-invalid': error ? true : undefined,
              onChange: (event) => onChange(event.currentTarget.value),
              onPaste: (event) => {
                event.preventDefault();
                onChange(event.clipboardData.getData('text'));
              },
            }}
          />
          {/* One line for both, so the message moves nothing. */}
          {error ? (
            <FieldError
              id={`${id}-help`}
              className="add-phone__help add-phone__error"
            >
              {error}
            </FieldError>
          ) : (
            <p id={`${id}-help`} className="add-phone__help">
              Six digits, on its own screen.
            </p>
          )}
          {powers}
        </>
      )}
      <div className="add-phone__pair">
        {!approved && (
          <button
            type="submit"
            style={primaryBtnStyle}
            disabled={busy || nothingChosen}
          >
            Connect
          </button>
        )}
        <button
          type="button"
          style={secondaryBtnStyle}
          disabled={busy}
          onClick={onNotMine}
        >
          {approved ? 'Cancel' : 'Not mine'}
        </button>
      </div>
      {!approved && onAnother && (
        <p className="add-phone__quiet">
          <button
            type="button"
            className="pairing-link-btn"
            disabled={busy}
            onClick={onAnother}
          >
            It’s another device: show a code
          </button>
        </p>
      )}
    </form>
  );
}

/** Step four: it is in, named, and says what it may do. */
export function AddPhoneConnected({
  name,
  busy,
  nameError,
  onRename,
  onDone,
  powers,
}: {
  name: string;
  busy: boolean;
  nameError: string | null;
  /** Absent when the Station does not let this reader rename it. */
  onRename?: (name: string) => Promise<boolean>;
  onDone: () => void;
  powers: ReactNode;
}) {
  const id = useId();
  const [draft, setDraft] = useState(name);
  const finish = async () => {
    const next = draft.trim();
    if (onRename && next && next !== name && !(await onRename(next))) return;
    onDone();
  };
  return (
    <form
      className="add-phone"
      aria-label={`${name} is connected`}
      onSubmit={(event) => {
        event.preventDefault();
        void finish();
      }}
    >
      <div role="status" className="add-phone__connected">
        <span className="add-phone__tick" aria-hidden="true">
          ✓
        </span>
        <h3>{name} is connected</h3>
      </div>
      {onRename ? (
        <div className="add-phone__name">
          <label htmlFor={id}>Name</label>
          <input
            id={id}
            className="pairing-field"
            value={draft}
            maxLength={64}
            disabled={busy}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? `${id}-error` : undefined}
            onChange={(event) => setDraft(event.target.value)}
          />
          {nameError && (
            <FieldError id={`${id}-error`} className="add-phone__error">
              {nameError}
            </FieldError>
          )}
        </div>
      ) : (
        <p>
          <strong>{name}</strong>
        </p>
      )}
      {powers}
      <button type="submit" style={primaryBtnStyle} disabled={busy}>
        Done
      </button>
      <p className="add-phone__quiet">Lost it? Remove it under Your devices.</p>
    </form>
  );
}
