// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const port = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@kontourai/station-sdk', () => ({ fetchVoicePort: port.fetch }));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://studio.example.test' }),
}));
vi.mock('../../../hooks/useVoiceSession', () => ({
  useVoiceSession: () => ({
    state: 'idle',
    transcript: '',
    connect: vi.fn(),
    disconnect: vi.fn(),
    isMuted: false,
    toggleMute: vi.fn(),
    error: null,
    audioLevel: 0,
  }),
}));

import { VoicePill } from '../VoicePill';

const REASON =
  'Voice isn’t available from this address. Use the Station app or the Station’s own address.';

afterEach(() => {
  cleanup();
  port.fetch.mockReset();
});

test('on an added address the control stays, disabled, and says why', async () => {
  port.fetch.mockRejectedValue(
    Object.assign(new Error(REASON), {
      code: 'voice_unavailable_from_address',
    }),
  );
  render(<VoicePill />);
  await waitFor(() =>
    expect(screen.getByTestId('voice-pill').getAttribute('title')).toBe(REASON),
  );
  const pill = screen.getByTestId('voice-pill');
  expect(pill.getAttribute('aria-disabled')).toBe('true');
  const describedBy = pill.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  expect(document.getElementById(describedBy!)?.textContent).toBe(REASON);
});

test('on the Station’s own address, or when the read fails otherwise, voice is offered as usual', async () => {
  port.fetch.mockResolvedValue(3143);
  render(<VoicePill />);
  const pill = screen.getByTestId('voice-pill');
  await waitFor(() => expect(port.fetch).toHaveBeenCalled());
  expect(pill.getAttribute('title')).toBe('Start voice session');
  expect(pill.getAttribute('aria-disabled')).toBeNull();
  cleanup();
  port.fetch.mockRejectedValue(new Error('Voice port unavailable'));
  render(<VoicePill />);
  await waitFor(() => expect(port.fetch).toHaveBeenCalledTimes(2));
  expect(screen.getByTestId('voice-pill').getAttribute('title')).toBe(
    'Start voice session',
  );
});
