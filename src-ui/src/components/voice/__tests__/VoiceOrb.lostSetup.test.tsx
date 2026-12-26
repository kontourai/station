/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const file = vi.hoisted(() => ({ here: false }));
vi.mock('../DictationSetup', () => {
  if (!file.here)
    throw Object.assign(new TypeError('Failed to fetch'), { lost: true });
  return { default: () => <p>Transcribe with</p> };
});
vi.mock('../../../contexts/VoiceProviderContext', () => ({
  useOptionalVoiceProviderContext: () => ({}),
}));
vi.mock('../useDictationEntry', () => ({
  useDictationEntry: () => {
    const [setupOpen, setSetupOpen] = useState(false);
    return {
      begin: () => setSetupOpen(true),
      closeSetup: () => setSetupOpen(false),
      setupOpen,
      needsSetup: true,
      checking: false,
    };
  },
}));

import { failedLazyBoundaries, RECOVERY_WAITS_MS } from '../../LazyBoundary';
import { VoiceOrb } from '../VoiceOrb';

beforeEach(() => {
  file.here = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  failedLazyBoundaries.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function press() {
  render(
    <VoiceOrb
      state={'idle' as never}
      supported
      onStart={vi.fn()}
      onStop={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button'));
}

// First: once the file has arrived, the module stays for the tests after it.
test('closing the window ends the wait: setup does not open for somebody who has gone on', async () => {
  press();
  await screen.findByText("Couldn't load this. Trying again.");
  fireEvent.click(
    screen.getByRole('button', { name: 'Close dictation setup' }),
  );
  file.here = true;
  await act(() => vi.advanceTimersByTimeAsync(RECOVERY_WAITS_MS[0] + 500));
  expect(screen.queryByText('Transcribe with')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a press whose setup did not arrive is answered in its window, which then fills by itself', async () => {
  press();
  expect(
    await screen.findByText("Couldn't load this. Trying again."),
  ).toBeTruthy();
  expect(screen.getByRole('dialog', { name: 'Set up dictation' })).toBeTruthy();
  file.here = true;
  await act(() => vi.advanceTimersByTimeAsync(RECOVERY_WAITS_MS[0] + 500));
  expect(await screen.findByText('Transcribe with')).toBeTruthy();
  expect(screen.queryByText("Couldn't load this. Trying again.")).toBeNull();
});
