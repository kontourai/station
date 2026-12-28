import { describe, expect, test } from 'vitest';
import {
  changesSignedInAccount,
  devicePersonChanged,
} from '../device-person.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  requestDevicePersonChanged,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../runtime-request-security.js';

const from = (deviceId: string, extra: object = {}) => {
  const request = new Request('http://station.test/events');
  setRuntimeAuthenticatedRequestPrincipal(request, {
    kind: 'credential',
    credential: `credential-of-${deviceId}`,
    authority: 'device-credential',
    source: 'bearer',
    deviceId,
    ...extra,
  });
  return request;
};

describe('a request and who is signed in on its device', () => {
  test('one that arrived before a change is over; a later one and another device are not', () => {
    const before = from('person-phone');
    const other = from('person-tablet');
    const here = from('person-phone', { locality: 'home-possession' });
    expect(requestDevicePersonChanged(before)).toBe(false);
    devicePersonChanged('person-phone');
    expect(requestDevicePersonChanged(before)).toBe(true);
    expect(requestDevicePersonChanged(other)).toBe(false);
    expect(requestDevicePersonChanged(here)).toBe(false);
    const later = from('person-phone');
    expect(requestDevicePersonChanged(later)).toBe(false);
    devicePersonChanged('person-phone');
    expect(requestDevicePersonChanged(later)).toBe(true);
    expect(requestDevicePersonChanged(before)).toBe(true);
  });

  test('a request whose body arrived during the change does not slip through', () => {
    const arriving = from('person-laptop');
    devicePersonChanged('person-laptop');
    const withBody = new Request('http://station.test/events');
    setRuntimeAuthenticatedRequestPrincipal(
      withBody,
      getRuntimeAuthenticatedRequestPrincipal(arriving)!,
    );
    expect(requestDevicePersonChanged(withBody)).toBe(true);
  });
});

describe('an answer that signs somebody in or out', () => {
  const answer = (sent: string | undefined, ...cookies: string[]) => {
    const headers = new Headers();
    for (const cookie of cookies) headers.append('set-cookie', cookie);
    return changesSignedInAccount(
      new Request('http://station.test/', {
        headers: sent ? { cookie: sent } : {},
      }),
      new Response(null, { headers }),
      ['account'],
    );
  };
  test.each([
    ['somebody signs in', undefined, ['account=a; Path=/; HttpOnly'], true],
    ['another person signs in', 'account=a', ['account=b; Path=/'], true],
    ['somebody signs out', 'account=a', ['account=; Max-Age=0; Path=/'], true],
    [
      'the same session is renewed',
      'account=a',
      ['account=a; Max-Age=9'],
      false,
    ],
    ['nobody was signed in', undefined, ['account=; Max-Age=0'], false],
    ['another cookie changes', 'account=a', ['theme=dark; Path=/'], false],
    ['nothing is set', 'account=a', [], false],
  ])('%s', (_name, sent, cookies, changes) => {
    expect(answer(sent, ...cookies)).toBe(changes);
  });
});
