/**
 * The ONE map of host-naming copy (archive#3843 §2).
 *
 * A paired device is a remote control for the host, not a second host.
 * Every affordance that executes on the host's machine therefore says two
 * different things depending on who is reading it — and before this, each
 * surface would have grown its own `deviceClass === 'paired' ? … : …`
 * ternary, which is how four screens end up describing the same machine
 * four ways.
 *
 * So the strings live here, both branches side by side, and every surface
 * calls {@link hostActionCopy}. Nothing composes a sentence about the host
 * anywhere else; `src-ui/src/components/host-action/__tests__` asserts that
 * the surfaces render exactly what this map produces, which is what makes
 * "single-sourced" a checkable claim rather than a convention.
 *
 * WHAT `reach` IS. Not decoration: it is the fact that decides which of
 * {@link HostAction}'s three branches a paired device gets.
 *  - `remote-safe` — the host performs it, the device only asks. The
 *    affordance renders unchanged and the host is named beside it.
 *  - `host-hands` — it needs a shell run there, a file placed there, a
 *    binary installed there. The affordance is replaced by the instruction,
 *    with the host named and (where there is one) the exact command to copy.
 *    Never a disabled button, never silently hidden.
 */

import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { DevicePresentation } from '@kontourai/station-contracts/system-status';
import { computerName } from '../../utils/computerName';

type HostActionReach = 'remote-safe' | 'host-hands';

export type HostActionId =
  /** archive#3843 — the SSH creator's trust command (archive#3733's creator). */
  | 'ssh-trust-command'
  /** archive#3843 — the first-run engines chapter's scan lede, where a row can be ticked. */
  | 'engine-scan'
  /** #1536 A4 — the same list where every engine is ALREADY set up. */
  | 'engine-scan-all-set'
  /** #1536 A4 — the same list where no row can be ticked, and not all are set up. */
  | 'engine-scan-none-selectable'
  /** archive#3843 — the first-run engines chapter's still-scanning line. */
  | 'engine-scan-pending'
  /** archive#3843 — an engine the scan did not find. */
  | 'engine-missing'
  /** An engine's install command, shown where the engine was not found. */
  | 'engine-install-command'
  /** "Check again" refused because this credential cannot ask the host to re-check. */
  | 'engine-recheck-not-permitted'
  /** archive#3843 — the Agents row's one fixing verb, accessibly named. */
  | 'agent-engine-setup'
  /** archive#3843 — the Developer surface's redacted log read. */
  | 'developer-logs'
  /**
   * A connection whose engine needs its own login run. Distinct from
   * `engine-missing`: that one is not installed, this one is installed and
   * signed out, and telling a user to sign in to something that is not there
   * is the defect this vocabulary exists to prevent.
   */
  | 'connection-sign-in'
  /**
   * A connection resolved through an ambient credential chain configured on
   * the host's filesystem (AWS profiles, SSO caches, IMDS). There is no
   * sign-in to perform and nothing to paste.
   */
  | 'connection-credentials'
  /**
   * A connection whose secret is pasted into Station and stored by Station.
   * `remote-safe` because that genuinely works from anywhere -- the key box
   * already posts to the host today -- so the affordance stays and only the
   * machine that will hold the key is named.
   */
  | 'connection-api-key'
  /** The sign-in panel's lede: where the engine's sign-in is kept. */
  | 'engine-sign-in'
  /** A sign-in the engine runs in a terminal, opened by Station on the host. */
  | 'engine-sign-in-terminal'
  /** A sign-in the engine runs itself, which may open a browser on the host. */
  | 'engine-sign-in-browser';

interface HostActionCopyEntry {
  reach: HostActionReach;
  /** What the person sitting at the host machine reads. */
  host: string;
  /** What a paired device reads. `hostName` is the host machine's own name. */
  paired: (hostName: string) => string;
}

export const HOST_ACTION_COPY: Record<HostActionId, HostActionCopyEntry> = {
  'ssh-trust-command': {
    // It appends a line to a known_hosts file on the machine `ssh` will run
    // from. Nothing a browser can do reaches that file.
    reach: 'host-hands',
    host: 'Copy command',
    paired: (hostName) =>
      `Run this on ${hostName}. It records the key in that computer's known_hosts file, so it only takes effect there.`,
  },
  'engine-scan': {
    reach: 'host-hands',
    host: 'Station found these on this computer. Pick the ones you use and Station sets up an agent for each.',
    paired: (hostName) =>
      `Station found these on ${hostName}, the computer it runs on. Pick the ones you use and Station sets up an agent for each.`,
  },
  'engine-scan-all-set': {
    // #1536 A4: the "pick" lede stood above three rows that all read
    // "Ready — Already set up as …", with nothing to tick — a verb with no
    // control under it. This says what happened instead of asking for an act
    // that is already done.
    reach: 'host-hands',
    host: 'Station found these on this computer and set each one up.',
    paired: (hostName) =>
      `Station found these on ${hostName}, the computer it runs on, and set each one up.`,
  },
  'engine-scan-none-selectable': {
    // Not all set up, but none tickable either. Deliberately claims nothing
    // about WHY — each row carries its own reason, and this lede must not
    // summarise a mix of them into one sentence that is wrong for some.
    reach: 'host-hands',
    host: 'Station found these on this computer. None can be set up from here yet; each row says why.',
    paired: (hostName) =>
      `Station found these on ${hostName}, the computer it runs on. None can be set up from here yet; each row says why.`,
  },
  'engine-scan-pending': {
    reach: 'host-hands',
    host: 'Looking for agent CLIs on this computer…',
    paired: (hostName) => `Looking for agent CLIs on ${hostName}…`,
  },
  'engine-missing': {
    // Deliberately still claims nothing about installation — `notReadyNote`'s
    // restraint (`reason` is orthogonal to `detected`) survives the rewrite.
    // Naming where it would have to be installed is an instruction, not an
    // observation.
    reach: 'host-hands',
    host: 'Not found on this computer.',
    paired: (hostName) =>
      `Not found on ${hostName}. Agent CLIs run on that computer, so it has to be installed there.`,
  },
  'engine-install-command': {
    // The CLI has to land on the host's PATH; running it on a phone or a
    // laptop that only pairs with Station installs nothing Station can use.
    reach: 'host-hands',
    host: 'Install it on this computer:',
    paired: (hostName) =>
      `Install it on ${hostName}. Engines run there, not on this device.`,
  },
  'engine-recheck-not-permitted': {
    // Re-checking runs the host user's login shell, so it needs the operate
    // scope. The plain list read still ran; only the re-check was refused.
    reach: 'remote-safe',
    host: 'This sign-in can’t ask Station to look again. The list shows what Station last found.',
    paired: (hostName) =>
      `This device can’t ask ${hostName} to look again. The Station operator can change this device’s permissions.`,
  },
  'connection-sign-in': {
    // The engine's own login runs on the host and writes to the credential
    // store there. Nothing a browser on another device can do reaches it.
    reach: 'host-hands',
    host: 'Sign in to finish connecting.',
    paired: (hostName) =>
      `Sign in on ${hostName}. The engine keeps its own credentials on that computer, so the login has to run there.`,
  },
  'connection-credentials': {
    reach: 'host-hands',
    host: 'Configure credentials to finish connecting.',
    paired: (hostName) =>
      `Configure credentials on ${hostName}. Station reads them from that computer's own credential chain.`,
  },
  'connection-api-key': {
    reach: 'remote-safe',
    // Empty host branch: on the host there is no second machine to name, and
    // the key box below says everything else. The paired branch names the
    // machine that will hold the key, because "where does this secret go" is
    // the question a person types one into a phone with.
    host: '',
    paired: (hostName) =>
      `The key is saved on ${hostName} and never sent back to this device.`,
  },
  'engine-sign-in': {
    // The engine signs in on the host and keeps its credentials there;
    // Station only starts the sign-in, from any device allowed to.
    reach: 'remote-safe',
    host: 'The engine keeps its own sign-in on this computer.',
    paired: (hostName) =>
      `Signing in here signs the engine in on ${hostName}. The engine keeps its sign-in there.`,
  },
  'engine-sign-in-terminal': {
    reach: 'remote-safe',
    host: "Opens the engine's own sign-in in a terminal on this computer.",
    paired: (hostName) =>
      `Opens the engine's own sign-in in a terminal on ${hostName}. Use that terminal from this device.`,
  },
  'engine-sign-in-browser': {
    reach: 'remote-safe',
    host: 'The engine may open a browser on this computer. If it shows a link, open it here.',
    paired: (hostName) =>
      `The engine may open a browser on ${hostName}. If it shows a link, open it on this device.`,
  },
  'agent-engine-setup': {
    // Setting up an engine sends you to Connections, which a paired device
    // can browse perfectly well — so the verb stays, and stays the ONLY verb
    // on the row (`tests/agents-readiness-board.spec.ts`'s one-verb
    // contract). All that changes is which machine the row's accessible name
    // says the engine would be set up on. A TRAILING CLAUSE rather than a
    // whole label, because the label is composed from the server's verb and
    // the agent's own name; the host is the third thing, not a replacement
    // for either.
    reach: 'remote-safe',
    host: '',
    paired: (hostName) => `on ${hostName}`,
  },
  'developer-logs': {
    // The read itself works from anywhere; redacts it for a principal
    // that did not prove home possession. Saying so is the whole point —
    // a silently degraded page reads as a broken one.
    reach: 'remote-safe',
    host: '',
    paired: (hostName) =>
      `Full logs are available on ${hostName}. This device shows a redacted copy.`,
  },
};

/**
 * What a sentence calls the computer Station runs on: its one name
 * (`computerName`). Without a name, "this computer" is true only on the host
 * itself; a paired phone or laptop, or a device whose presentation has not
 * loaded, says "the computer Station runs on", so a sentence never names the
 * wrong machine.
 */
export function hostLabel(
  p: DevicePresentation | undefined,
  text: (source: string) => string = String,
): string {
  return (
    computerName(p) ??
    (p?.deviceClass === 'host'
      ? text('this computer')
      : text('the computer Station runs on'))
  );
}

/**
 * The same as the start of a sentence, for somebody who may be sitting at it:
 * "This computer" there, its name from anywhere else.
 */
export function stationComputer(p: DevicePresentation | undefined): string {
  if (p?.deviceClass === 'host')
    return currentDeviceNoun().stationComputerStart;
  return computerName(p) ?? 'The computer Station runs on';
}

/**
 * The copy for `id` as the CURRENT device should read it.
 *
 * `presentation` is `undefined` while the server has not answered. That is
 * not a device class and must not be guessed at: the host branch is
 * returned, because it is the wording that makes no claim about a second
 * machine.
 */
export function hostActionCopy(
  id: HostActionId,
  presentation: DevicePresentation | undefined,
): string {
  const entry = HOST_ACTION_COPY[id];
  return presentation?.deviceClass === 'paired'
    ? entry.paired(hostLabel(presentation))
    : entry.host;
}
