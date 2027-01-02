// @vitest-environment jsdom
import { ChatHttpError } from '@kontourai/station-sdk/client';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { DecisionError } from '../DecisionError';

afterEach(cleanup);

test("a notification's approval in a chat with a part of somebody else's reads as on every other surface", () => {
  const words =
    'Somebody else started all or part of this chat, so this request can’t be approved. You can still deny it.';
  render(
    <DecisionError
      error={new ChatHttpError(403, words, 'chat-part-somebody-elses')}
      onRetry={vi.fn()}
      openHref="/?chat=a"
    />,
  );
  expect(screen.getByText('Not approved')).toBeTruthy();
  expect(screen.getByText(words)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open chat' })).toBeTruthy();
});

test('any other refused decision keeps its own title', () => {
  render(<DecisionError error={new ChatHttpError(403, 'No', 'another')} />);
  expect(screen.getByText('Decision refused')).toBeTruthy();
});
