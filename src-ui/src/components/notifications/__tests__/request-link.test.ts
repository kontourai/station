/** @vitest-environment jsdom */
import { afterEach, expect, test, vi } from 'vitest';
import { navigationStore } from '../../../contexts/NavigationContext';
import { openRequestInInbox } from '../request-link';

const request = { requestId: 'req 1', threadId: 'chat-1' };
const params = () => new URLSearchParams(window.location.search);
const onPhone = (phone: boolean) =>
  vi.stubGlobal('matchMedia', () => ({ matches: phone }));

afterEach(() => {
  vi.unstubAllGlobals();
  navigationStore.navigate('/');
});

test('opens the Inbox at the request, in place of an older link', () => {
  onPhone(false);
  navigationStore.navigate('/inbox', { approval: 'old', project: 'atlas' });
  openRequestInInbox(request);
  expect(window.location.pathname).toBe('/inbox');
  expect(params().get('request')).toBe('req 1');
  expect(params().get('thread')).toBe('chat-1');
  expect(params().has('approval')).toBe(false);
  expect(params().has('project')).toBe(false);
});

test.each([
  ['a phone closes the chat', true, false],
  ['a computer makes a full chat smaller', false, true],
])('with the Inbox already behind the chat, %s', (_name, phone, open) => {
  onPhone(phone);
  navigationStore.navigate('/inbox');
  navigationStore.setDockState(true, true);
  openRequestInInbox(request);
  const { isDockOpen, isDockMaximized } = navigationStore.getSnapshot();
  expect(isDockOpen).toBe(open);
  expect(isDockMaximized).toBe(false);
  expect(params().get('request')).toBe('req 1');
});
