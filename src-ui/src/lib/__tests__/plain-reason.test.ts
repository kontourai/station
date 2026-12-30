import { expect, test } from 'vitest';
import { isPlainReason } from '../plain-reason';

test.each([
  'Another device changed it',
  'Only the owner can change this.',
  'Blocked by policy',
  'Name must not be empty.',
  'Der Name wird bereits verwendet.',
  'An API key is needed for OpenAI/Anthropic.',
  'Use 24/7 mode or 1/2 of it: both work.',
])('a person can read: %s', (said) => {
  expect(isPlainReason(said)).toBe(true);
});

test.each([
  '',
  'spawn /usr/local/bin/reports ENOENT',
  'connect ECONNREFUSED',
  'TypeError: x is not a function',
  "Can't open C:\\Users\\me\\file",
  'See http://127.0.0.1:4100/health',
  '{"code":"refused"}',
  'invalid_execution_review',
  'first line\nsecond line',
])('only a developer can read: %s', (said) => {
  expect(isPlainReason(said)).toBe(false);
});
