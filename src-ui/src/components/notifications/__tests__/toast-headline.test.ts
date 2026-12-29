import { expect, test } from 'vitest';
import { splitHeadline } from '../toast-headline';

test.each([
  ['Couldn’t save. Try again.', ['Couldn’t save.', ' Try again.']],
  ['Is it ready? “Billing API” is.', ['Is it ready?', ' “Billing API” is.']],
  // One sentence, however it ends, has no headline of its own.
  ['Copied to clipboard', ['Copied to clipboard', '']],
  ['Marked done.', ['Marked done.', '']],
  // A dot that ends no sentence.
  ['Station v1.2 is ready', ['Station v1.2 is ready', '']],
  ['Opened src/app.ts in Files', ['Opened src/app.ts in Files', '']],
])('%s', (message, expected) => {
  const parts = splitHeadline(message);
  expect(parts).toEqual(expected);
  expect(parts.join('')).toBe(message);
});
