import { expect, test } from 'vitest';
import { projectSiteOrigin } from '../projectBrowser';

test.each([
  'https://user@example.com/',
  'http://example.com/',
  'https://127.1:4343/',
  'https://[::1]/',
  'https://tauri.localhost/',
  'https://printer.local/',
  'file:///example.com',
  'about:blank',
  'invalid',
])('does not offer a separate site for %s', (url) => {
  expect(projectSiteOrigin(url)).toBeUndefined();
});
test('drops all shared navigation details except the canonical origin', () => {
  expect(projectSiteOrigin('https://EXAMPLE.COM:9443/a?q=secret#here')).toBe(
    'https://example.com:9443',
  );
});
