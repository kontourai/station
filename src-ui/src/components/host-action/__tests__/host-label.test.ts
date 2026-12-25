import { describe, expect, it } from 'vitest';
import {
  hostActionCopy,
  hostLabel,
  stationComputer,
} from '../host-action-copy';

describe('hostLabel: what a sentence calls the computer Station runs on', () => {
  it('uses the computer’s own name when it has one, on the host or from a paired device', () => {
    expect(hostLabel({ deviceClass: 'host', hostName: 'Test Host' })).toBe(
      'Test Host',
    );
    expect(hostLabel({ deviceClass: 'paired', hostName: 'Test Host' })).toBe(
      'Test Host',
    );
  });

  it('says "this computer" without a name only on the host itself', () => {
    expect(hostLabel({ deviceClass: 'host', hostName: '' })).toBe(
      'this computer',
    );
  });

  it('never calls the host "this computer" from a paired device with no name', () => {
    expect(hostLabel({ deviceClass: 'paired', hostName: '' })).toBe(
      'the computer Station runs on',
    );
  });

  it('does not guess before the device presentation has loaded', () => {
    expect(hostLabel(undefined)).toBe('the computer Station runs on');
  });
});

describe('after a rename every sentence uses the new name', () => {
  const renamed = { hostName: 'studio-3', stationName: 'Studio Mac' };

  it('on the host and from a paired device', () => {
    expect(hostLabel({ deviceClass: 'host', ...renamed })).toBe('Studio Mac');
    expect(hostLabel({ deviceClass: 'paired', ...renamed })).toBe('Studio Mac');
    expect(stationComputer({ deviceClass: 'paired', ...renamed })).toBe(
      'Studio Mac',
    );
    expect(
      hostActionCopy('developer-logs', { deviceClass: 'paired', ...renamed }),
    ).toBe(
      'Full logs are available on Studio Mac. This device shows a redacted copy.',
    );
  });

  it('and a name of spaces is no name', () => {
    expect(
      hostLabel({
        deviceClass: 'host',
        hostName: 'studio-3',
        stationName: ' ',
      }),
    ).toBe('studio-3');
  });
});

describe('stationComputer: which computer, to who may be sitting at it', () => {
  it('is this one on the host, and named from anywhere else', () => {
    expect(stationComputer({ deviceClass: 'host', hostName: 'studio' })).toBe(
      'This computer',
    );
    expect(stationComputer({ deviceClass: 'paired', hostName: 'studio' })).toBe(
      'studio',
    );
    expect(stationComputer(undefined)).toBe('The computer Station runs on');
  });
});
