import { readFileSync } from 'node:fs';
import {
  isWindowsRoundTripUtcIso,
  probeExactProcessIdentity,
} from '@kontourai/station-shared/process-identity';
import {
  currentPluginChangeHost,
  type PluginChangeHost,
} from './plugin-change-host.js';

/**
 * What can be said about the process that fenced a plugin.
 *
 * - `ended`: the mark was written on this computer, and no process here has
 *   its id with its start time. Only this lets Station act without a person.
 * - `running`: it is still there.
 * - `possibly-running`: a process has its id, and Station cannot tell whether
 *   it is the same one.
 * - `unproven`: no such process is here, but nothing says that the mark was
 *   written here. Another computer may be using the same data folder.
 */
export type PluginRetirementOwnerState =
  | 'ended'
  | 'running'
  | 'possibly-running'
  | 'unproven';

/** Two start times say something about each other only in the same format. */
function startTimeFormat(birth: string): 'linux' | 'windows' | 'ps' | null {
  if (/^linux:[0-9a-f-]{36}:\d+$/.test(birth)) return 'linux';
  if (isWindowsRoundTripUtcIso(birth)) return 'windows';
  return /^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(
    birth,
  )
    ? 'ps'
    : null;
}

function currentLinuxBoot(): string | null {
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  } catch {
    return null;
  }
}

export function observePluginRetirementOwner(
  owner: { pid: number; birth: string },
  /** The computer recorded with the mark; null for one that has none. */
  host: PluginChangeHost | null,
  observe: {
    probe?: (pid: number) => ReturnType<typeof probeExactProcessIdentity>;
    here?: () => PluginChangeHost | null;
    linuxBoot?: () => string | null;
  } = {},
): PluginRetirementOwnerState {
  const {
    probe = probeExactProcessIdentity,
    here = currentPluginChangeHost,
    linuxBoot = currentLinuxBoot,
  } = observe;
  const recorded = startTimeFormat(owner.birth);
  const process = probe(owner.pid);
  if (process.state === 'exact') {
    if (process.identity.start === owner.birth) return 'running';
    if (!recorded || startTimeFormat(process.identity.start) !== recorded)
      return 'possibly-running';
  } else if (process.state !== 'dead') return 'possibly-running';
  const current = host && recorded ? here() : null;
  if (!host || !current || host.machine !== current.machine) return 'unproven';
  if (host.processes === current.processes) return 'ended';
  // Written in another container of this computer, which may still run. A
  // restart of the computer ended it all the same.
  const boot = linuxBoot();
  return boot && recorded === 'linux' && owner.birth.split(':')[1] !== boot
    ? 'ended'
    : 'unproven';
}
