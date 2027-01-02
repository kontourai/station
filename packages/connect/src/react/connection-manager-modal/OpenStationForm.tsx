import { useId } from 'react';
import { currentDeviceNoun } from '../../core/currentDevice';
import { accessRequestNeedsOwnAddress } from '../../core/devicePairing';
import { normalizeHostInput } from '../../core/hostInput';
import {
  HttpConnectionConsent,
  useHttpConnectionConsent,
} from '../HttpConnectionConsent';

/** What a person chose to allow when they asked to open another Station. */
export interface OpenStationChoices {
  address: string;
  name: string;
  /** Use the Station from this device (the add-and-request flow). */
  deviceSelected: boolean;
  /** Let the Station this page belongs to send work to the new one. */
  peerSelected: boolean;
}

interface OpenStationFormProps {
  name: string;
  url: string;
  packagedApp: boolean;
  onNameChange: (value: string) => void;
  onUrlChange: (value: string) => void;
  /** True while the host's compatibility is being checked before it is saved. */
  checking: boolean;
  deviceSelected: boolean;
  peerSelected: boolean;
  onDeviceSelectedChange: (value: boolean) => void;
  onPeerSelectedChange: (value: boolean) => void;
  /**
   * Present only when this device can set up peer access (the Station this
   * page belongs to has a name and is reachable for it): the second choice
   * is absent, not disabled, where it is not offered.
   */
  peerSetup?: { controllerName: string };
  /** Only the first choice: today's add-and-request flow. */
  onRequestAccess: () => void;
  /** The second choice, alone or with the first: hand over to the dialog. */
  onSetUp: (choices: OpenStationChoices) => void;
  onEnterCode: () => void;
  /** Scanning is offered only where this browser can have a camera. */
  onScanCode?: () => void;
}

/** The host a typed address names, or `undefined` while it names none. */
function hostOf(address: string): string | undefined {
  try {
    return new URL(normalizeHostInput(address)).hostname || undefined;
  } catch {
    return undefined;
  }
}

function addressIsValid(address: string): boolean {
  const trimmed = address.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(normalizeHostInput(trimmed));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The page's form to open another Station: its address and the name this
 * device gives it, then what to allow. A browser asks at the destination’s
 * own address. The app can save it here and ask directly. The Connect a
 * Station dialog handles peer setup, with the address and both choices.
 */
export function OpenStationForm({
  name,
  url,
  packagedApp,
  onNameChange,
  onUrlChange,
  checking,
  deviceSelected,
  peerSelected,
  onDeviceSelectedChange,
  onPeerSelectedChange,
  peerSetup,
  onRequestAccess,
  onSetUp,
  onEnterCode,
  onScanCode,
}: OpenStationFormProps) {
  const httpConsent = useHttpConnectionConsent(url);
  const groupId = useId();
  // What the choices call the Station: the name typed for it, else its host.
  const called = name.trim() || hostOf(url) || 'it';
  // The same word opens a sentence: "It approves…", not "it approves…".
  const calledAtStart = called === 'it' ? 'It' : called;
  const chosen = deviceSelected || (peerSetup !== undefined && peerSelected);
  const valid = addressIsValid(url);
  const disabled = !valid || !chosen || checking || !httpConsent.allowed;
  // Use the same destination as the direct request panel, before saving
  // or switching Stations. Peer setup has its own consent and handoff.
  const askThere =
    valid &&
    deviceSelected &&
    !(peerSetup && peerSelected) &&
    accessRequestNeedsOwnAddress(httpConsent.origin, packagedApp);
  const submit = () => {
    if (disabled || askThere) return;
    if (peerSetup !== undefined && peerSelected)
      onSetUp({
        address: url.trim(),
        name: name.trim(),
        deviceSelected,
        peerSelected,
      });
    else onRequestAccess();
  };
  return (
    <div className="station-connect-form station-connect-open-form">
      <div className="station-connect-open-form__fields">
        <label className="station-connect-field">
          <span className="station-connect-field__label">Address</span>
          <input
            type="text"
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            placeholder="https://station.example.ts.net"
            className="station-connect-input"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit();
            }}
          />
        </label>
        <label className="station-connect-field">
          <span className="station-connect-field__label">
            Name on this device
          </span>
          <input
            type="text"
            value={name}
            onChange={(event) => onNameChange(event.target.value)}
            placeholder="Optional"
            className="station-connect-input"
          />
        </label>
      </div>
      <HttpConnectionConsent consent={httpConsent} />
      <fieldset className="station-connect-choices" aria-labelledby={groupId}>
        <legend id={groupId} className="station-connect-choices__legend">
          What should be allowed?
        </legend>
        <label className="station-connect-choice">
          <input
            type="checkbox"
            checked={deviceSelected}
            onChange={(event) => onDeviceSelectedChange(event.target.checked)}
          />
          <span className="station-connect-choice__text">
            <span className="station-connect-choice__title">
              Use {called} from this device
            </span>
            <span className="station-connect-choice__detail">
              {askThere ? (
                'Ask for access in a new tab at the Station’s own address. Use a code to add it here.'
              ) : (
                <>
                  Saves it here. {calledAtStart} approves{' '}
                  {currentDeviceNoun().noun} first.
                </>
              )}
            </span>
          </span>
        </label>
        {peerSetup ? (
          <label className="station-connect-choice">
            <input
              type="checkbox"
              checked={peerSelected}
              onChange={(event) => onPeerSelectedChange(event.target.checked)}
            />
            <span className="station-connect-choice__text">
              <span className="station-connect-choice__title">
                Let {peerSetup.controllerName} send work to {called}
              </span>
              <span className="station-connect-choice__detail">
                A separate consent, kept on {peerSetup.controllerName}. You can
                turn it on later under Other Stations.
              </span>
            </span>
          </label>
        ) : null}
      </fieldset>
      <div className="station-connect-btn-row">
        {askThere && !disabled ? (
          <a
            href={httpConsent.origin}
            target="_blank"
            rel="noopener noreferrer"
            className="station-connect-btn station-connect-btn--primary"
          >
            Open that address
          </a>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={disabled}
            className="station-connect-btn station-connect-btn--primary"
          >
            {checking
              ? 'Checking…'
              : askThere
                ? 'Open that address'
                : 'Request access'}
          </button>
        )}
      </div>
      <p className="station-connect-open__steps">
        Or connect with a code:{' '}
        <button
          type="button"
          className="station-connect-link"
          onClick={onEnterCode}
        >
          Enter a code
        </button>
        {onScanCode ? (
          <>
            {' · '}
            <button
              type="button"
              className="station-connect-link"
              onClick={onScanCode}
            >
              Scan a QR code
            </button>
          </>
        ) : null}
      </p>
    </div>
  );
}
