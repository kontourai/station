import { describe, expect, test } from 'vitest';
import { parseAllowedAddress } from '../allowed-addresses.js';

describe('parseAllowedAddress', () => {
  test.each([
    ['https://laptop.example.test', 'https://laptop.example.test'],
    ['https://laptop.example.test/', 'https://laptop.example.test'],
    ['  http://laptop.example.test:8080  ', 'http://laptop.example.test:8080'],
    // A browser reports the scheme and host in lower case and leaves out the
    // default port, so those are the only things normalised.
    ['HTTPS://Laptop.Example.Test', 'https://laptop.example.test'],
    ['https://laptop.example.test:443', 'https://laptop.example.test'],
    ['http://laptop.example.test:80', 'http://laptop.example.test'],
    ['http://laptop.example.test:443', 'http://laptop.example.test:443'],
    ['http://127.0.0.1:5173', 'http://127.0.0.1:5173'],
    ['http://[::1]:5173', 'http://[::1]:5173'],
    // A browser sends a non-ASCII host in its ASCII form.
    [
      `https://b${String.fromCodePoint(0xfc)}cher.example`,
      'https://xn--bcher-kva.example',
    ],
  ])('reads %j as the origin %s', (typed, origin) => {
    expect(parseAllowedAddress(typed)).toBe(origin);
  });

  // Each of these is something the URL parser would quietly turn into an
  // origin the operator did not write.
  test.each([
    ['an empty query', 'https://laptop.example.test?'],
    ['an empty query after a slash', 'https://laptop.example.test/?'],
    ['an empty fragment', 'https://laptop.example.test#'],
    ['an empty fragment after a slash', 'https://laptop.example.test/#'],
    ['a query', 'https://laptop.example.test/?x=1'],
    ['a fragment', 'https://laptop.example.test/#top'],
    ['user-info', 'https://user@laptop.example.test'],
    ['user-info with a password', 'https://user:pw@laptop.example.test'],
    ['an empty user-info marker', 'https://@laptop.example.test'],
    [
      'a user-info marker that hides the host',
      'https://good.example@evil.example',
    ],
    ['a backslash in place of a slash', 'https://laptop.example.test\\'],
    ['a backslash that hides a host', 'https://good.example\\@evil.example'],
    ['a backslash path', 'https://laptop.example.test\\app'],
    ['a path', 'https://laptop.example.test/app'],
    ['two trailing slashes', 'https://laptop.example.test//'],
    ['a percent-encoded host', 'https://laptop%2eexample.test'],
    ['a wildcard', 'https://*.example.test'],
    ['another scheme', 'ftp://laptop.example.test'],
    ['a scheme alone', 'https://'],
    ['a scheme with a single slash', 'https:/laptop.example.test'],
    ['no scheme', 'laptop.example.test'],
    ['a tab inside', 'https://laptop.exam\tple.test'],
    ['a space inside', 'https://laptop example.test'],
    [
      'a hidden character',
      `https://laptop.example${String.fromCodePoint(0x200b)}.test`,
    ],
    ['an empty port', 'https://laptop.example.test:'],
    ['a zero port', 'https://laptop.example.test:0'],
    ['a port with a leading zero', 'https://laptop.example.test:0443'],
    ['a port out of range', 'https://laptop.example.test:65536'],
    ['a port that is not a number', 'https://laptop.example.test:https'],
    ['an empty host with a port', 'https://:8080'],
    ['an unclosed IPv6 literal', 'http://[::1:5173'],
    ['a host with an empty label', 'https://laptop..example.test'],
    ['a host that starts with a dot', 'https://.example.test'],
  ])('refuses %s', (_name, typed) => {
    expect(parseAllowedAddress(typed)).toBeNull();
  });

  // A browser treats `example.com.` as an origin of its own, apart from
  // `example.com`. Neither is guessed from the other.
  test('refuses a host with a trailing dot, and keeps the same host without it', () => {
    expect(parseAllowedAddress('https://laptop.example.test.')).toBeNull();
    expect(parseAllowedAddress('https://laptop.example.test.:8443')).toBeNull();
    expect(parseAllowedAddress('https://laptop.example.test')).toBe(
      'https://laptop.example.test',
    );
  });

  // A host the parser would read as another one is refused: a page there
  // reports the rewritten form, which is not what was typed.
  test.each([
    ['a short IPv4 form', 'http://127.1'],
    ['a hexadecimal IPv4 form', 'http://0x7f.0.0.1'],
    ['a decimal IPv4 form', 'http://2130706433'],
  ])('refuses %s', (_name, typed) => {
    expect(parseAllowedAddress(typed)).toBeNull();
  });

  test.each([undefined, null, 5, {}, ['https://laptop.example.test'], ''])(
    'refuses a value that is not text: %j',
    (value) => {
      expect(parseAllowedAddress(value)).toBeNull();
    },
  );

  test('refuses text longer than an origin can be', () => {
    expect(
      parseAllowedAddress(`https://${'a'.repeat(250)}.example.test`),
    ).toBeNull();
  });
});
