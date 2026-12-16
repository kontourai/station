import { execFile } from 'node:child_process';
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';
import { join } from 'node:path';

/**
 * Which network the Wi-Fi listener (#6048) was turned on for: the interface
 * that carried this computer's default route, the private subnet it had
 * there, and the MAC address of that network's default gateway. A computer
 * that joins another network (another office, a café, a hotspot) presents a
 * different identity, and the listener pauses until the operator confirms the
 * new one. The same subnet with another gateway, as two home routers that
 * both hand out 192.168.1.0/24 would give, is a different network.
 *
 * The SSID is not part of it: macOS reports it as `<redacted>` to a process
 * without Location Services permission, so it cannot be read without a new
 * entitlement.
 */
export interface LanNetworkIdentity {
  interface: string;
  /** CIDR of the interface's private address, such as `192.168.1.0/24`. */
  subnet: string;
  /** Lower-case, colon-separated, zero-padded. */
  gatewayMac: string;
}

/** The network this computer is on now, and its private address there. */
export interface LanNetwork extends LanNetworkIdentity {
  address: string;
  gateway: string;
}

/** What this computer's default route says, or why it cannot be used. */
export type LanNetworkObservation =
  | { kind: 'usable'; network: LanNetwork }
  | { kind: 'unusable'; reason: string };

/** The default route as the operating system reports it. */
export interface DefaultRoute {
  interface: string;
  gateway: string;
  gatewayMac?: string;
}

/**
 * Tunnels, VPNs, bridges and virtual adapters. A device on them is not on
 * this Wi-Fi, so the listener never opens there, even when the default route
 * goes through one (a full-tunnel VPN): then it waits for the real network.
 * Names cover macOS (`utun`, `ipsec`, `bridge`, `vmnet`, `awdl`, `llw`,
 * `anpi`), Linux (`tun`, `tap`, `wg`, `docker`, `br-`, `veth`, `virbr`,
 * `vboxnet`, `zt`) and Windows adapter names, which Node reports as their
 * connection names (`vEthernet (WSL)`, `VMware Network Adapter VMnet8`,
 * `VirtualBox Host-Only Network`, `Tailscale`, `OpenVPN TAP-Windows6`).
 */
const EXCLUDED_INTERFACE =
  /^(lo|utun|ppp|ipsec|tun|tap|wg|docker|br-|bridge|vmnet|veth|vboxnet|virbr|zt|tailscale|awdl|llw|anpi|gif|stf|ap\d)/i;
const EXCLUDED_WINDOWS_ADAPTER =
  /(vethernet|hyper-v|vmware|virtualbox|vbox|tap-windows|\btap\b|wireguard|tailscale|zerotier|openvpn|vpn|loopback|wsl|docker|bluetooth)/i;

export function isExcludedInterface(name: string): boolean {
  return EXCLUDED_INTERFACE.test(name) || EXCLUDED_WINDOWS_ADAPTER.test(name);
}

/** An RFC 1918 IPv4 address: what a device on the same Wi-Fi can reach. */
export function isPrivateIpv4(address: string): boolean {
  return (
    address.startsWith('10.') ||
    address.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(address)
  );
}

export function sameNetwork(
  a: LanNetworkIdentity,
  b: LanNetworkIdentity,
): boolean {
  return (
    a.interface === b.interface &&
    a.subnet === b.subnet &&
    a.gatewayMac === b.gatewayMac
  );
}

/** `4:42:1a:91:79:90` and `04-42-1A-91-79-90` both read `04:42:1a:91:79:90`. */
export function normalizeMac(raw: string): string | undefined {
  const parts = raw.trim().split(/[:-]/);
  if (
    parts.length !== 6 ||
    !parts.every((part) => /^[0-9a-f]{1,2}$/i.test(part))
  )
    return undefined;
  const mac = parts
    .map((part) => part.padStart(2, '0').toLowerCase())
    .join(':');
  // An incomplete ARP entry, or a broadcast placeholder, is no gateway.
  return mac === '00:00:00:00:00:00' || mac === 'ff:ff:ff:ff:ff:ff'
    ? undefined
    : mac;
}

function ipv4ToNumber(address: string): number {
  return (
    address
      .split('.')
      .reduce((value, octet) => (value << 8) + Number(octet), 0) >>> 0
  );
}

function numberToIpv4(value: number): string {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');
}

function prefixLength(netmask: string): number {
  return ipv4ToNumber(netmask).toString(2).replace(/0/g, '').length;
}

function subnetOf(address: string, netmask: string): string {
  const mask = ipv4ToNumber(netmask);
  return `${numberToIpv4((ipv4ToNumber(address) & mask) >>> 0)}/${prefixLength(netmask)}`;
}

function contains(address: string, netmask: string, other: string): boolean {
  const mask = ipv4ToNumber(netmask);
  return (
    (ipv4ToNumber(address) & mask) >>> 0 === (ipv4ToNumber(other) & mask) >>> 0
  );
}

/**
 * The network to listen on: the default route's interface, when it is not a
 * tunnel or virtual adapter, its private IPv4 address on the gateway's subnet,
 * and the gateway's MAC address.
 */
export function observeLanNetwork(
  route: DefaultRoute | undefined,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): LanNetworkObservation {
  if (!route)
    return {
      kind: 'unusable',
      reason:
        'This computer has no network connection. Check the Wi-Fi or Ethernet connection.',
    };
  if (isExcludedInterface(route.interface))
    return {
      kind: 'unusable',
      reason:
        'This computer’s connection goes through a VPN or virtual network, so devices on the Wi-Fi can’t reach it.',
    };
  const candidates = (interfaces[route.interface] ?? []).filter(
    (entry) =>
      !entry.internal &&
      entry.family === 'IPv4' &&
      isPrivateIpv4(entry.address),
  );
  const entry =
    candidates.find((candidate) =>
      contains(candidate.address, candidate.netmask, route.gateway),
    ) ?? candidates[0];
  if (!entry)
    return {
      kind: 'unusable',
      reason:
        'This computer has no private network address. Check the Wi-Fi or Ethernet connection.',
    };
  if (!route.gatewayMac)
    return {
      kind: 'unusable',
      reason: 'Station can’t identify this network yet. It will try again.',
    };
  return {
    kind: 'usable',
    network: {
      interface: route.interface,
      address: entry.address,
      subnet: subnetOf(entry.address, entry.netmask),
      gateway: route.gateway,
      gatewayMac: route.gatewayMac,
    },
  };
}

export type RunCommand = (command: string, args: string[]) => Promise<string>;

const COMMAND_TIMEOUT_MS = 3000;

const runCommand: RunCommand = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: COMMAND_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/** macOS: `route -n get default`, then `arp -n <gateway>`. */
export async function readDarwinDefaultRoute(
  run: RunCommand = runCommand,
): Promise<DefaultRoute | undefined> {
  const route = await run('/sbin/route', ['-n', 'get', 'default']);
  const gateway = /^\s*gateway:\s*(\S+)/m.exec(route)?.[1];
  const name = /^\s*interface:\s*(\S+)/m.exec(route)?.[1];
  if (!gateway || !name || !/^\d+\.\d+\.\d+\.\d+$/.test(gateway))
    return undefined;
  const arp = await run('/usr/sbin/arp', ['-n', gateway]).catch(() => '');
  const mac = new RegExp(
    `\\(${gateway.replace(/\./g, '\\.')}\\) at (\\S+) on (\\S+)`,
  ).exec(arp);
  return {
    interface: name,
    gateway,
    gatewayMac:
      mac && mac[2] === name && mac[1] ? normalizeMac(mac[1]) : undefined,
  };
}

/** Linux: `/proc/net/route` (lowest metric default) and `/proc/net/arp`. */
export async function readLinuxDefaultRoute(
  read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8'),
): Promise<DefaultRoute | undefined> {
  const rows = (await read('/proc/net/route'))
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(
      (row) =>
        row.length >= 8 &&
        row[1] === '00000000' &&
        row[7] === '00000000' &&
        (Number.parseInt(row[3] ?? '0', 16) & 0x2) !== 0,
    )
    .sort((a, b) => Number(a[6]) - Number(b[6]));
  const best = rows[0];
  if (!best?.[0] || !best[2]) return undefined;
  const hex = best[2];
  const gateway = [6, 4, 2, 0]
    .map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16))
    .join('.');
  const arp = await read('/proc/net/arp').catch(() => '');
  const entry = arp
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .find((row) => row[0] === gateway && row[5] === best[0]);
  return {
    interface: best[0],
    gateway,
    gatewayMac: entry?.[3] ? normalizeMac(entry[3]) : undefined,
  };
}

/**
 * Windows: the lowest-metric `0.0.0.0` route from `route print`, its
 * interface named by matching its address, and `arp -a <gateway>`.
 */
export async function readWindowsDefaultRoute(
  run: RunCommand = runCommand,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): Promise<DefaultRoute | undefined> {
  const routes = (await run('route', ['print', '-4', '0.0.0.0']))
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter(
      (row) =>
        row.length === 5 &&
        row[0] === '0.0.0.0' &&
        row[1] === '0.0.0.0' &&
        /^\d+\.\d+\.\d+\.\d+$/.test(row[2] ?? ''),
    )
    .sort((a, b) => Number(a[4]) - Number(b[4]));
  const best = routes[0];
  if (!best?.[2] || !best[3]) return undefined;
  const [, , gateway, local] = best;
  const name = Object.entries(interfaces).find(([, entries]) =>
    (entries ?? []).some((entry) => entry.address === local),
  )?.[0];
  if (!name || !gateway) return undefined;
  const arp = await run('arp', ['-a', gateway]).catch(() => '');
  const mac = arp
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .find((row) => row[0] === gateway)?.[1];
  return {
    interface: name,
    gateway,
    gatewayMac: mac ? normalizeMac(mac) : undefined,
  };
}

/** This computer's default route, or `undefined` when it has none. */
export async function readDefaultRoute(
  platform: NodeJS.Platform = process.platform,
): Promise<DefaultRoute | undefined> {
  try {
    if (platform === 'darwin') return await readDarwinDefaultRoute();
    if (platform === 'linux') return await readLinuxDefaultRoute();
    if (platform === 'win32') return await readWindowsDefaultRoute();
  } catch {
    // No default route (`route` exits non-zero), or the table is unreadable.
  }
  return undefined;
}

/** Where the network a listener was turned on for is kept. */
export interface LanNetworkStore {
  read(): Promise<LanNetworkIdentity | undefined>;
  write(identity: LanNetworkIdentity | undefined): Promise<void>;
}

function isIdentity(value: unknown): value is LanNetworkIdentity {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.interface === 'string' &&
    typeof record.subnet === 'string' &&
    typeof record.gatewayMac === 'string'
  );
}

/**
 * `<STATION_HOME>/config/lan-listener-network.json`, readable only by its
 * owner. It never leaves this computer. Turning the listener off removes it.
 */
export function fileLanNetworkStore(homeDir: string): LanNetworkStore {
  const directory = join(homeDir, 'config');
  const path = join(directory, 'lan-listener-network.json');
  return {
    async read() {
      try {
        const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
        return isIdentity(parsed)
          ? {
              interface: parsed.interface,
              subnet: parsed.subnet,
              gatewayMac: parsed.gatewayMac,
            }
          : undefined;
      } catch {
        // Missing or unreadable: no network was confirmed, so none is trusted.
        return undefined;
      }
    },
    async write(identity) {
      if (!identity) {
        await rm(path, { force: true });
        return;
      }
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(
        temporary,
        `${JSON.stringify({
          interface: identity.interface,
          subnet: identity.subnet,
          gatewayMac: identity.gatewayMac,
        })}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
      try {
        await chmod(temporary, 0o600);
        await rename(temporary, path);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    },
  };
}
