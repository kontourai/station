import {
  type ExecFileSyncOptionsWithStringEncoding,
  execFileSync,
} from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readlinkSync } from 'node:fs';
import { win32 } from 'node:path';

/**
 * Which computer writes a mark, so that another one that uses the same data
 * folder never mistakes the writer's process for one of its own. Kept as a
 * hash: it is only ever compared.
 */
export interface PluginChangeHost {
  readonly machine: string;
  /** Linux: processes in another namespace are invisible here. */
  readonly processes?: string;
}

const PROBE: ExecFileSyncOptionsWithStringEncoding = {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
  timeout: 3_000,
  windowsHide: true,
};

function machineId(platform: NodeJS.Platform): string | undefined {
  if (platform === 'linux')
    return /^([0-9a-f]{32})\s*$/.exec(
      readFileSync('/etc/machine-id', 'utf8'),
    )?.[1];
  if (platform === 'darwin')
    return /"IOPlatformUUID" = "([0-9A-Fa-f-]{36})"/.exec(
      execFileSync(
        '/usr/sbin/ioreg',
        ['-rd1', '-c', 'IOPlatformExpertDevice'],
        { ...PROBE, env: {} },
      ),
    )?.[1];
  if (platform === 'win32') {
    const root = process.env.SystemRoot ?? 'C:\\Windows';
    return /MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{36})/.exec(
      execFileSync(
        win32.join(root, 'System32', 'reg.exe'),
        [
          'query',
          'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
          '/v',
          'MachineGuid',
          '/reg:64',
        ],
        { ...PROBE, env: { SystemRoot: root } },
      ),
    )?.[1];
  }
  return undefined;
}

let known: PluginChangeHost | undefined;

/** Null when this computer cannot be told; the mark then proves nothing. */
export function currentPluginChangeHost(): PluginChangeHost | null {
  if (known) return known;
  try {
    const id = machineId(process.platform);
    if (!id) return null;
    known = Object.freeze({
      machine: createHash('sha256')
        .update(`station plugin change:${id.toLowerCase()}`)
        .digest('hex'),
      ...(process.platform === 'linux'
        ? { processes: readlinkSync('/proc/self/ns/pid') }
        : {}),
    });
    return known;
  } catch {
    return null;
  }
}

export function parsePluginChangeHost(value: unknown): PluginChangeHost | null {
  try {
    const host = JSON.parse(String(value)) as Record<string, unknown> | null;
    if (
      typeof host?.machine !== 'string' ||
      !/^[0-9a-f]{64}$/.test(host.machine) ||
      (host.processes !== undefined && typeof host.processes !== 'string')
    )
      return null;
    return {
      machine: host.machine,
      ...(host.processes === undefined ? {} : { processes: host.processes }),
    };
  } catch {
    return null;
  }
}
