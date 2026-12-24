/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { giveTypingTo, holdTyping, takeTypingBack } from '../typing-ahead';

const start = document.createElement('textarea');
const chat = document.createElement('textarea');
const other = document.createElement('button');
/** Keys go wherever the focus is, as in a browser. */
const type = (text: string) => {
  const at = document.activeElement;
  if (at instanceof HTMLTextAreaElement) at.value += text;
};
const intoChat = (text: string) => {
  chat.value += text;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  start.value = '';
  chat.value = '';
  document.body.replaceChildren(start, other);
  start.focus();
});
afterEach(() => {
  giveTypingTo(() => {});
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('keys typed before the new box is there stand in it, in order', () => {
  type('First message');
  holdTyping(start);
  start.remove();
  type('Next ');
  giveTypingTo(intoChat);
  type('wor');
  document.body.append(chat);
  chat.focus();
  type('ds');
  expect(chat.value).toBe('Next words');
  expect(document.querySelectorAll('textarea')).toHaveLength(1);
});

test('a refused start gives the text back, and the focus', () => {
  holdTyping(start);
  type('Next words');
  expect(takeTypingBack()).toEqual({ text: 'Next words', focus: true });
  expect(takeTypingBack()).toBeUndefined();
});

test('a started chat keeps what was typed for it', () => {
  holdTyping(start);
  type('Next words');
  giveTypingTo(intoChat);
  expect(takeTypingBack()).toBeUndefined();
  vi.advanceTimersByTime(5_000);
  expect(chat.value).toBe('Next words');
  expect(document.activeElement).toBe(document.body);
});

test('moving the focus elsewhere hands the text over and leaves it there', () => {
  holdTyping(start);
  type('Next');
  giveTypingTo(intoChat);
  other.focus();
  expect(chat.value).toBe('Next');
  expect(document.activeElement).toBe(other);
});

test('another window taking the focus ends nothing', () => {
  holdTyping(start);
  type('Next');
  giveTypingTo(intoChat);
  const field = document.activeElement as HTMLTextAreaElement;
  vi.mocked(document.hasFocus).mockReturnValue(false);
  field.blur();
  expect(chat.value).toBe('');
  vi.mocked(document.hasFocus).mockReturnValue(true);
  field.focus();
  type(' words');
  document.body.append(chat);
  chat.focus();
  expect(chat.value).toBe('Next words');
});

test('Start pressed without the box in use takes no focus', () => {
  other.focus();
  holdTyping(start);
  expect(document.activeElement).toBe(other);
  expect(takeTypingBack()).toBeUndefined();
});
