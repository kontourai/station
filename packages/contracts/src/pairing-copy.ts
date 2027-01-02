import {
  formatMatchNumber,
  pendingMatchNumberDescription,
} from './match-number-display.js';

export { formatMatchNumber } from './match-number-display.js';

export const pairingApprovalCopy = {
  operatorDevice:
    'This device will be yours. It acts as you, the Station owner, with the access you approve here.',
  mismatchTitle: 'Number didn\u2019t match',
  mismatchMessage: (deviceName: string) =>
    `The request from ${deviceName} was turned down. If it\u2019s your device, ask for access again on it. It will show a new number.`,
  decided:
    'That request has already been decided or has expired. Nothing was changed.',
  incomplete: 'Type all six digits.',
  overlong: 'That\u2019s more than six digits.',
  numberLabel: 'Number shown on the device',
  numberNote: 'Whoever approves types this number.',
  numberHelp: (deviceName: string) =>
    `Type the six digits \u201c${deviceName}\u201d shows. A different number turns the request down.`,
};

export const pairingUpgradeCopy = {
  update_required:
    'This Station now asks whoever approves to type a number your device shows. Update Station on this device, then ask again.',
  match_number_upgrade_required:
    'The Station needs an update before it can take this request. Update it, then try again.',
  match_number_required:
    'Approving now needs the six-digit number the device shows. Update Station on this device, then approve again.',
} as const;

/**
 * The ONE map of pairing-state copy (station#3849).
 *
 * Three components render the same two pairing states - a request the Station
 * declined, and a request still waiting for approval - and before this they
 * rendered them three ways: `packages/connect`'s `DevicePairingPanel` inside
 * the request dialog, `src-ui`'s `PendingPairingReconciler` as a chrome
 * banner, and `src-ui`'s `OnboardingGate` as the connection banner. Two of the
 * wordings said "host", which `docs/glossary.md` forbids introducing: it is a
 * user-facing synonym for Station, and one concept gets one word.
 *
 * It lives HERE, in contracts, because the two consumers are in different
 * packages and contracts is the only module both may import. `settings-registry.ts`
 * already establishes that rendered copy has a home here.
 *
 * WHAT IT DELIBERATELY DOES NOT COLLAPSE. `declined-access-request` and
 * `declined-device` are the SAME server outcome with different subjects, and
 * station#3387 is why that distinction is load-bearing: the panel is open for
 * one request the reader just made, so "this access request" is its subject;
 * the reconciler and the gate render chrome that may be about a Station the
 * reader is not looking at, so its subject is the device relative to that
 * Station and the banner names it. Collapsing them would put the wrong subject
 * on one of the two surfaces. Two ids keep both true from one map.
 *
 * NAMING THE MACHINE. `stationLabel` is the BROWSER-LOCAL connection label \u2014
 * `SavedConnection.name`, which every one of these render sites already has in
 * scope, and which two of them already use. `devicePresentation.hostName` is
 * deliberately not consulted: `GET /api/system/status` requires a credential,
 * and a device reading this copy is exactly a device that does not have one,
 * so the server's own name for itself is unknowable here by construction.
 * Absent a label the copy still has to name a subject; it says "the Station",
 * which is the vocabulary's own word for the thing.
 *
 * NOT IN THIS MAP: the transport-wait strings ("Waiting to reach X..."). They
 * say nothing this contract forbids, and the panel renders that state as two
 * elements while the gate renders it as one sentence - a difference in shape,
 * not in wording, which a copy map is the wrong tool to reconcile.
 */

/**
 * A pairing state, named by its outcome AND its subject. Two ids may describe
 * one server outcome; see the note above on why that is the point.
 */
export type PairingStateCopyId =
  | 'mismatch-access-request'
  | 'mismatch-pairing-code'
  | 'mismatch-device'
  | 'legacy-pending'
  /** A decline, read inside the dialog that made the request. */
  | 'declined-access-request'
  /** A decline, read as chrome about a device on a possibly-other Station. */
  | 'declined-device'
  | 'waiting-for-approval'
  | 'waiting-for-code-approval'
  | 'expired-access-request'
  | 'expired-pairing-code'
  /**
   * The offer is gone before anyone acted on it - consumed by another
   * exchange, cancelled by the host, or lost to a Station restart (#2228).
   * Same subject split as the expired pair: the dialog that made the request
   * speaks about the request; chrome speaks about the device.
   */
  | 'unavailable-access-request'
  | 'unavailable-pairing-code';

export interface PairingStateCopy {
  /**
   * A short heading, for the surfaces that render a titled banner. Never
   * names the machine - the surfaces that show a title show the message
   * beneath it, and naming the Station twice in one banner reads as two
   * different Stations.
   */
  readonly title: string;
  /** The sentence(s) a reader acts on. */
  readonly message: string;
  readonly matchNumberDescription?: string;
  readonly shortMessage?: string;
}

/**
 * The subject at the start of a sentence. "The Station" rather than "this
 * Station" so an unnamed machine reads as a noun phrase and a named one drops
 * straight in.
 */
function sentenceSubject(stationLabel: string | undefined): string {
  return stationLabel?.trim() || 'The Station';
}

/** The subject mid-sentence \u2014 "\u2026for approval on Kontour" / "\u2026on this Station". */
function objectSubject(stationLabel: string | undefined): string {
  return stationLabel?.trim() || 'this Station';
}

const PAIRING_STATE_COPY: Record<
  PairingStateCopyId,
  (stationLabel: string | undefined) => PairingStateCopy
> = {
  'mismatch-access-request': (label) => ({
    title: pairingApprovalCopy.mismatchTitle,
    message: `${sentenceSubject(label)} turned this request down because the number typed there didn\u2019t match this one. Ask again to get a new number.`,
  }),
  'mismatch-pairing-code': (label) => ({
    title: pairingApprovalCopy.mismatchTitle,
    message: `${sentenceSubject(label)} turned this request down because the number typed there didn\u2019t match this one. Create a new pairing code there and enter it here.`,
  }),
  'mismatch-device': (label) => ({
    title: pairingApprovalCopy.mismatchTitle,
    message: `${sentenceSubject(label)} turned this device down because the number typed there didn\u2019t match. Ask for access again if that was you.`,
  }),
  'legacy-pending': () => ({
    title: 'Waiting for approval',
    message:
      'This request was sent before this device could show a number. Ask again to get one.',
  }),
  'declined-access-request': (label) => ({
    title: 'Access request declined',
    message: `${sentenceSubject(label)} declined this access request.`,
  }),
  'declined-device': (label) => ({
    title: 'Access request declined',
    message: `${sentenceSubject(label)} declined this device. Request access again if that was unexpected.`,
  }),
  'waiting-for-approval': (label) => ({
    title: 'Waiting for approval',
    message: `Waiting for approval on ${objectSubject(label)}\u2026`,
  }),
  'waiting-for-code-approval': (label) => ({
    title: 'Waiting for approval',
    message: `Waiting for the code to be approved on ${objectSubject(label)}\u2026`,
  }),
  'expired-access-request': (label) => ({
    title: 'This request has expired',
    message: `The request to ${objectSubject(label)} wasn’t finished in time. Ask again to connect.`,
  }),
  'expired-pairing-code': (label) => ({
    title: 'Pairing code expired',
    message: `This code expired before pairing finished. Create a new code on ${objectSubject(label)}.`,
  }),
  'unavailable-access-request': (label) => ({
    title: 'Access request no longer available',
    message: `${sentenceSubject(label)} no longer has this request \u2014 it was cancelled, already used, or the Station restarted. Request access again.`,
  }),
  'unavailable-pairing-code': (label) => ({
    title: 'Pairing code no longer available',
    message: `${sentenceSubject(label)} no longer has this pairing code \u2014 it was already used, cancelled, or the Station restarted. Create a new code on ${objectSubject(label)}.`,
  }),
};

/**
 * The one read of pairing-state copy. `stationLabel` is the browser-local
 * connection label when this device has one, and omitted when it does not.
 */
export function pairingStateCopy(
  id: PairingStateCopyId,
  stationLabel?: string,
  options?: { matchNumber?: string },
): PairingStateCopy {
  const copy = PAIRING_STATE_COPY[id](stationLabel);
  if (
    options?.matchNumber &&
    (id === 'waiting-for-approval' || id === 'waiting-for-code-approval')
  ) {
    const { visual } = formatMatchNumber(options.matchNumber);
    return {
      ...copy,
      message: `${copy.message.replace(/\u2026$/, '.')} Your number is ${visual}.`,
      matchNumberDescription: pendingMatchNumberDescription(
        options.matchNumber,
      ),
      shortMessage: `${copy.title} \u00b7 ${visual}`,
    };
  }
  return copy;
}

/** Preserve every digit so callers can refuse an overlong entry. */
export function normalizeMatchNumberEntry(raw: string): string {
  return raw.normalize('NFKC').replace(/\D/g, '');
}

/** Every id, for a test that must iterate the whole map rather than a sample. */
export const PAIRING_STATE_COPY_IDS = Object.keys(
  PAIRING_STATE_COPY,
) as readonly PairingStateCopyId[];

/**
 * The words for connecting a device, in one place (#6048). Every surface that
 * offers one of these actions names it the same way, so a person told to
 * "Scan a QR code" on one screen finds a control with that name on the next.
 *
 * - `connectDevice` is the Station-side action: it shows a QR code and a
 *   pairing code for another device to use. Every entry point on the computer
 *   (the Station menu, the Station page, the tray) and the dialog it opens
 *   use it.
 * - `scanQrCode` and `enterPairingCode` are the two ways the device being
 *   connected uses that code: point a camera at the QR code, or type the
 *   pairing code. Station's own scanner uses `scanQrCode` too, so a phone
 *   has one scanning label; the phone's Camera app is named in prose only.
 * - `removeDevice` ends a device's access, in every device list (Station ›
 *   Devices with access and the Stations manager). "Revoke" stays only where
 *   it names a different thing: an outside app's sign-in grant, or a phone's
 *   own operating-system permission.
 * - `devicesWithAccess` is the list of connected devices, wherever it is
 *   listed (the dialog, the desktop tray).
 */
export const PAIRING_LABELS = {
  connectDevice: 'Connect a device',
  scanQrCode: 'Scan a QR code',
  enterPairingCode: 'Enter a pairing code',
  removeDevice: 'Remove',
  devicesWithAccess: 'Devices with access',
} as const;
