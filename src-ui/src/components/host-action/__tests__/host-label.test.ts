import { describe, expect, it } from 'vitest';
import { hostLabel } from '../host-action-copy';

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
