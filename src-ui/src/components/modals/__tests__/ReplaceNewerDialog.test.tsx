/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { type NewerField, ReplaceNewerDialog } from '../ReplaceNewerDialog';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function ask(what: string, newer: NewerField[], savedAt?: string) {
  const onGoBack = vi.fn();
  const onReplace = vi.fn();
  const onUseNewer = vi.fn();
  render(
    <ReplaceNewerDialog
      isOpen
      what={what}
      savedAt={savedAt}
      newer={newer}
      onGoBack={onGoBack}
      onUseNewer={onUseNewer}
      onReplace={onReplace}
    />,
  );
  return { onGoBack, onReplace, onUseNewer };
}

test('shows both texts, what differs, and when the newer one was saved', () => {
  vi.useFakeTimers({ now: new Date('2026-12-23T10:02:30Z') });
  const { onGoBack, onReplace } = ask(
    'instructions',
    [
      {
        label: 'Instructions',
        text: 'Be brief.\nAnswer in French.',
        yours: 'Be brief.\nAnswer in German.',
      },
    ],
    '2026-12-23T10:00:00Z',
  );
  screen.getByRole('alertdialog', { name: 'Replace the newer instructions?' });
  screen.getByText(/^Saved 2m ago somewhere else/);
  expect(
    [...document.querySelectorAll('mark')].map((mark) => mark.textContent),
  ).toEqual(['Answer in German.', 'Answer in French.']);
  fireEvent.click(screen.getByRole('button', { name: 'Replace with mine' }));
  expect(onReplace).toHaveBeenCalledOnce();
  expect(onGoBack).not.toHaveBeenCalled();
});

test('names a change that is not text, and gives no time Station does not know', () => {
  const { onGoBack } = ask('settings', [
    { label: 'Runs on' },
    { label: 'Tools' },
  ]);
  screen.getByText('Changed there: Runs on, Tools');
  screen.getByText(/^Saved somewhere else/);
  fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
  expect(onGoBack).toHaveBeenCalledOnce();
});

test('Enter and Escape both go back, so nothing is replaced by accident', () => {
  const { onGoBack, onReplace } = ask('skill', [{ label: 'Body', text: 'x' }]);
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Go back' }),
  );
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(onGoBack).toHaveBeenCalledOnce();
  expect(onReplace).not.toHaveBeenCalled();
});
