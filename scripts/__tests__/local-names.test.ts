import { describe, expect, it } from 'vitest';
import { localNameFindings, localNamePattern } from '../lib/local-names.mjs';

const offline = {
  computer: ['cedar-lamp.local', 'Cedar Lamp'],
  ssh: '',
  tailnet: null,
  login: 'avery',
};
const pattern = localNamePattern({
  ...offline,
  ssh: 'Host spruce-box oakbox # ignored\n HostName=maple.lan\nHost * !skip *.example\n',
  tailnet: {
    MagicDNSSuffix: 'blue-grove.ts.net',
    Self: { HostName: 'silver-fern' },
    Peer: {
      tablet: {
        HostName: 'Copper Finch',
        DNSName: 'birch-pad.blue-grove.ts.net.',
      },
    },
  },
});

describe('names on added lines', () => {
  it.each([
    'cedar-lamp',
    'Cedar Lamp',
    'CEDAR_LAMP',
    'CedarLamp',
    'cedar.lamp',
    'Cedar%20Lamp',
    'Cedar%2DLamp',
    'Cedar–Lamp',
    'env-cedar-lamp',
    'spruce-box',
    'oakbox',
    'maple.lan',
    'silver-fern',
    'Copper Finch',
    'birch-pad',
    'blue-grove',
    'https://other.blue-grove.ts.net/',
    '/Users/avery/file',
    '/home/avery',
    String.raw`C:\Users\avery\repo`,
  ])('finds %s', (text) => {
    expect(pattern.test(text)).toBe(true);
  });

  it.each([
    'cedar-lamps',
    'redcedar-lamp',
    'oakboxes',
    'ordinary.example',
    'ignored',
    'skip',
    'avery',
    '/home/avery-2/',
    '/Users/avery.md',
  ])('leaves %s alone', (text) => {
    expect(pattern.test(text)).toBe(false);
  });

  it('works offline and ignores common labels even if assigned to a device', () => {
    const local = localNamePattern({
      ...offline,
      computer: ['cedar-lamp', 'Server', 'studio', 'Kontour'],
    });
    expect(local.test('Server Studio Kontour')).toBe(false);
    expect(local.test('cedar-lamp')).toBe(true);
    expect(local.test('/home/avery/')).toBe(true);
  });

  it('omits the source, checks additions only and allows one exact location', () => {
    const diff = [
      '--- a/guide.md',
      '+++ b/guide.md',
      '@@ -1,2 +1,3 @@',
      '-cedar-lamp',
      ' oakbox',
      '+++ oakbox',
      '+cedar-lamp',
      '--- /dev/null',
      '+++ b/log.txt',
      '@@ -0,0 +2 @@',
      '+oakbox',
    ].join('\n');
    expect(localNameFindings(diff, pattern, 'guide.md:2')).toEqual([
      'guide.md:3: a name of this computer',
      'log.txt:2: a name of this computer',
    ]);
  });

  it('does not leak the name even if it appears in the path', () => {
    expect(
      localNameFindings(
        '+++ b/oakbox.txt\n@@ -0,0 +1 @@\n+oakbox',
        pattern,
        undefined,
      ),
    ).toEqual(['[redacted]:1: a name of this computer']);
  });
});
