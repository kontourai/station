// @vitest-environment node
/**
 * #6048: which network the Wi-Fi listener may open on. The default route's
 * interface only, never a tunnel, VPN, bridge or virtual adapter, identified
 * by its subnet and its gateway's MAC address. Each platform's route and
 * neighbour tables are parsed from captured output.
 */
import { stat } from 'node:fs/promises';
import type { NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  fileLanNetworkStore,
  isExcludedInterface,
  normalizeMac,
  observeLanNetwork,
  readDarwinDefaultRoute,
  readLinuxDefaultRoute,
  readWindowsDefaultRoute,
  sameNetwork,
} from '../lan-network.js';

const makeTempDir = trackTempDirs();

function ipv4(address: string, netmask: string): NetworkInterfaceInfo {
  return {
    address,
    netmask,
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal: false,
    cidr: null,
  };
}

/** A laptop with Docker, a VM bridge and a tailnet beside its Wi-Fi. */
const interfaces = {
  lo0: [{ ...ipv4('127.0.0.1', '255.0.0.0'), internal: true }],
  en0: [ipv4('192.168.50.124', '255.255.255.0')],
  bridge100: [ipv4('192.168.64.1', '255.255.255.0')],
  docker0: [ipv4('172.17.0.1', '255.255.0.0')],
  utun4: [ipv4('10.8.0.2', '255.255.255.255')],
  'vEthernet (WSL)': [ipv4('172.28.16.1', '255.255.240.0')],
};

describe('observeLanNetwork', () => {
  it('uses only the default route’s interface, with its subnet and gateway MAC', () => {
    expect(
      observeLanNetwork(
        {
          interface: 'en0',
          gateway: '192.168.50.1',
          gatewayMac: '04:42:1a:91:79:90',
        },
        interfaces,
      ),
    ).toEqual({
      kind: 'usable',
      network: {
        interface: 'en0',
        address: '192.168.50.124',
        subnet: '192.168.50.0/24',
        gateway: '192.168.50.1',
        gatewayMac: '04:42:1a:91:79:90',
      },
    });
  });

  it('ignores a default route through a VPN, tunnel, bridge or virtual adapter', () => {
    for (const name of [
      'utun4',
      'bridge100',
      'docker0',
      'vEthernet (WSL)',
      'wg0',
      'tun0',
      'tap0',
      'ppp0',
      'ipsec0',
      'br-1a2b3c',
      'vmnet8',
      'veth12ab',
      'vboxnet0',
      'Tailscale',
      'VMware Network Adapter VMnet8',
      'VirtualBox Host-Only Network',
      'OpenVPN TAP-Windows6',
    ]) {
      expect(isExcludedInterface(name), name).toBe(true);
      expect(
        observeLanNetwork(
          {
            interface: name,
            gateway: '10.8.0.1',
            gatewayMac: '02:00:00:00:00:01',
          },
          interfaces,
        ),
        name,
      ).toMatchObject({ kind: 'unusable' });
    }
    for (const name of [
      'en0',
      'en1',
      'eth0',
      'wlan0',
      'wlp2s0',
      'Wi-Fi',
      'Ethernet',
    ])
      expect(isExcludedInterface(name), name).toBe(false);
  });

  it('is unusable with no route, no private address, or an unidentified gateway', () => {
    expect(observeLanNetwork(undefined, interfaces)).toMatchObject({
      kind: 'unusable',
    });
    expect(
      observeLanNetwork(
        {
          interface: 'en7',
          gateway: '192.168.1.1',
          gatewayMac: '02:00:00:00:00:01',
        },
        { en7: [ipv4('203.0.113.5', '255.255.255.0')] },
      ),
    ).toMatchObject({ kind: 'unusable' });
    expect(
      observeLanNetwork(
        { interface: 'en0', gateway: '192.168.50.1' },
        interfaces,
      ),
    ).toEqual({
      kind: 'unusable',
      reason: 'Station can’t identify this network yet. It will try again.',
    });
  });

  it('tells networks apart by interface, subnet and gateway MAC', () => {
    const home = {
      interface: 'en0',
      subnet: '192.168.1.0/24',
      gatewayMac: '04:42:1a:91:79:90',
    };
    expect(sameNetwork(home, { ...home })).toBe(true);
    expect(
      sameNetwork(home, { ...home, gatewayMac: '04:42:1a:91:79:91' }),
    ).toBe(false);
    expect(sameNetwork(home, { ...home, subnet: '192.168.2.0/24' })).toBe(
      false,
    );
    expect(sameNetwork(home, { ...home, interface: 'en1' })).toBe(false);
  });
});

describe('default route readers', () => {
  it('reads macOS `route -n get default` and `arp -n`', async () => {
    const run = async (command: string, args: string[]) => {
      if (command === '/sbin/route')
        return `   route to: default
destination: default
       mask: default
    gateway: 192.168.50.1
  interface: en0
      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>
`;
      expect(args).toEqual(['-n', '192.168.50.1']);
      return '? (192.168.50.1) at 4:42:1a:91:79:90 on en0 ifscope [ethernet]\n';
    };
    await expect(readDarwinDefaultRoute(run)).resolves.toEqual({
      interface: 'en0',
      gateway: '192.168.50.1',
      gatewayMac: '04:42:1a:91:79:90',
    });
    // An incomplete entry identifies nothing.
    await expect(
      readDarwinDefaultRoute(async (command) =>
        command === '/sbin/route'
          ? 'gateway: 192.168.50.1\ninterface: en0\n'
          : '? (192.168.50.1) at (incomplete) on en0 ifscope [ethernet]\n',
      ),
    ).resolves.toEqual({
      interface: 'en0',
      gateway: '192.168.50.1',
      gatewayMac: undefined,
    });
  });

  it('reads Linux `/proc/net/route` (lowest metric) and `/proc/net/arp`', async () => {
    const files: Record<string, string> = {
      '/proc/net/route': `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0
wlan0\t00000000\t0132A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0
eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0
`,
      '/proc/net/arp': `IP address       HW type     Flags       HW address            Mask     Device
192.168.1.1      0x1         0x2         aa:bb:cc:dd:ee:ff     *        eth0
192.168.50.1     0x1         0x2         04:42:1a:91:79:90     *        wlan0
`,
    };
    await expect(
      readLinuxDefaultRoute(async (path) => files[path] ?? ''),
    ).resolves.toEqual({
      interface: 'eth0',
      gateway: '192.168.1.1',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
    });
  });

  it('reads Windows `route print` (lowest metric) and `arp -a`', async () => {
    const run = async (command: string) =>
      command === 'route'
        ? `===========================================================================
IPv4 Route Table
===========================================================================
Active Routes:
Network Destination        Netmask          Gateway       Interface  Metric
          0.0.0.0          0.0.0.0      172.28.16.1      172.28.16.5   5000
          0.0.0.0          0.0.0.0      192.168.1.1    192.168.1.100     25
        127.0.0.0        255.0.0.0         On-link         127.0.0.1    331
`
        : `
Interface: 192.168.1.100 --- 0x5
  Internet Address      Physical Address      Type
  192.168.1.1           aa-bb-cc-dd-ee-0f     dynamic
`;
    await expect(
      readWindowsDefaultRoute(run, {
        'Wi-Fi': [ipv4('192.168.1.100', '255.255.255.0')],
        'vEthernet (WSL)': [ipv4('172.28.16.5', '255.255.240.0')],
      }),
    ).resolves.toEqual({
      interface: 'Wi-Fi',
      gateway: '192.168.1.1',
      gatewayMac: 'aa:bb:cc:dd:ee:0f',
    });
  });

  it('normalizes MAC addresses and refuses placeholders', () => {
    expect(normalizeMac('4:42:1A:91:79:9')).toBe('04:42:1a:91:79:09');
    expect(normalizeMac('AA-BB-CC-DD-EE-FF')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeMac('00:00:00:00:00:00')).toBeUndefined();
    expect(normalizeMac('ff:ff:ff:ff:ff:ff')).toBeUndefined();
    expect(normalizeMac('(incomplete)')).toBeUndefined();
  });
});

describe('fileLanNetworkStore', () => {
  it('keeps the confirmed network readable only by its owner, and forgets it', async () => {
    const home = makeTempDir('station-lan-network-');
    const store = fileLanNetworkStore(home);
    await expect(store.read()).resolves.toBeUndefined();
    const identity = {
      interface: 'en0',
      subnet: '192.168.50.0/24',
      gatewayMac: '04:42:1a:91:79:90',
    };
    await store.write(identity);
    await expect(fileLanNetworkStore(home).read()).resolves.toEqual(identity);
    const path = join(home, 'config', 'lan-listener-network.json');
    if (process.platform !== 'win32')
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    await store.write(undefined);
    await expect(store.read()).resolves.toBeUndefined();
  });
});
