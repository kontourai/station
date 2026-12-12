/**
 * @vitest-environment jsdom
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { usePanePromptChrome } from '../paneHostShellChrome';

function Pane({ onResult }: { onResult: (value: string | null) => void }) {
  const { prompt: requestPrompt, promptChrome } = usePanePromptChrome(
    true,
    'Files',
  );
  return (
    <>
      <button
        type="button"
        onClick={() => void requestPrompt({ title: 'Name' }).then(onResult)}
      >
        Open prompt
      </button>
      {promptChrome}
    </>
  );
}

test('a rejected pane prompt can be replaced, dismissed with Escape, and retried', async () => {
  vi.doMock('../../components/modals/PromptModal', () => {
    throw new Error('Prompt chunk unavailable');
  });
  const result = vi.fn();

  try {
    render(<Pane onResult={result} />);
    const opener = screen.getByRole('button', { name: 'Open prompt' });
    opener.focus();
    fireEvent.click(opener);
    const first = await screen.findByRole('dialog', { name: 'Name' });
    expect(first.contains(document.activeElement)).toBe(true);
    expect(
      within(first).getByText('From Files', {
        selector: '.station-dialog__subtitle',
      }),
    ).toBeTruthy();

    opener.focus();
    act(() => {
      fireEvent.click(opener);
      // The first dialog is still mounted until React commits the replacement.
      fireEvent.keyDown(first, { key: 'Escape' });
    });
    await waitFor(() => expect(result.mock.calls).toEqual([[null]]));
    await waitFor(() => expect(first.isConnected).toBe(false));
    const replacement = await screen.findByRole('dialog', { name: 'Name' });
    expect(
      within(replacement).getByText("Couldn't load the prompt."),
    ).toBeTruthy();
    fireEvent.keyDown(replacement, { key: 'Escape' });

    await waitFor(() => expect(result.mock.calls).toEqual([[null], [null]]));
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(screen.queryByRole('dialog', { name: 'Name' })).toBeNull();

    fireEvent.click(opener);
    const failed = await screen.findByRole('dialog', { name: 'Name' });
    vi.doUnmock('../../components/modals/PromptModal');
    fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }));
    const input = await screen.findByRole('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'main' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() =>
      expect(result.mock.calls).toEqual([[null], [null], ['main']]),
    );
    await waitFor(() => expect(document.activeElement).toBe(opener));
  } finally {
    vi.doUnmock('../../components/modals/PromptModal');
  }
});
