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
  /** The packaged app may ask any Station; a browser page only its own. */
  packagedApp?: boolean;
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
  if (!addressIsValid(address)) return undefined;
  try {
    return new URL(normalizeHostInput(address)).hostname || undefined;
  } catch {
    return undefined;
  }
}

function addressIsValid(address: string): boolean {
  const trimmed = address.trim();
  // Chromium accepts a space in a host by escaping it, which names nothing.
  if (!trimmed || /\s/u.test(trimmed)) return false;
  try {
    const url = new URL(normalizeHostInput(trimmed));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The page's form to open another Station: its address and the name this
 * device gives it, then what to allow. "Use it from this device" saves the
 * Station here and asks it for access; "let this Station send work to it" is a
 * separate consent that the Connect a Station dialog owns, so choosing it
 * hands over there with the address and both choices. Nothing here widens
 * access by itself.
 */
export function OpenStationForm({
  name,
  url,
  onNameChange,
  onUrlChange,
  checking,
  deviceSelected,
  peerSelected,
  onDeviceSelectedChange,
  onPeerSelectedChange,
  peerSetup,
  packagedApp = false,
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
  // A Station takes a browser's request only from its own address, so asking
  // from here could never work: the way in is that address, or a code.
  const ownAddress =
    valid && deviceSelected && !(peerSetup !== undefined && peerSelected)
      ? new URL(normalizeHostInput(url.trim())).origin
      : undefined;
  const askThere =
    ownAddress !== undefined &&
    accessRequestNeedsOwnAddress(ownAddress, packagedApp);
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
              Saves it here. {calledAtStart} approves {currentDeviceNoun().noun}{' '}
              first.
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
        {askThere ? (
          <a
            href={ownAddress}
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
            {checking ? 'Checking…' : 'Request access'}
          </button>
        )}
      </div>
      {askThere ? (
        <p className="station-connect-open__steps">
          A browser asks for access on the Station’s own page. A code works from
          here.
        </p>
      ) : null}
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
