// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const port = vi.hoisted(() => ({
  fetch: vi.fn(),
  connect: vi.fn(),
  active: false,
  toggle: vi.fn(),
  disconnect: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', () => ({ fetchVoicePort: port.fetch }));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://studio.example.test' }),
}));
vi.mock('../../../hooks/useVoiceSession', () => ({
  useVoiceSession: () => ({
    state: port.active ? 'listening' : 'idle',
    transcript: '',
    connect: port.connect,
    disconnect: port.disconnect,
    isMuted: false,
    toggleMute: port.toggle,
    error: null,
    audioLevel: 0,
  }),
}));

import { VoicePill } from '../VoicePill';

const REASON =
  'Voice isn’t available from this address. Use the Station app or the Station’s own address.';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  port.active = false;
  port.fetch.mockReset();
  port.connect.mockReset();
});

async function closedPill() {
  port.fetch.mockRejectedValue(
    Object.assign(new Error(REASON), {
      code: 'voice_unavailable_from_address',
    }),
  );
  render(<VoicePill />);
  await waitFor(() =>
    expect(screen.getByTestId('voice-pill').getAttribute('title')).toBe(REASON),
  );
  return screen.getByTestId('voice-pill');
}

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

test('tapping the closed control shows its reason in a visible status bubble and starts no voice session', async () => {
  const pill = await closedPill();
  // Nothing is announced or drawn until the control is asked.
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(pill);
  const bubble = screen.getByRole('status');
  expect(bubble.textContent).toBe(REASON);
  expect(bubble.className).toContain('voice-pill__transcript--visible');
  expect(pill.contains(bubble)).toBe(true);
  expect(port.connect).not.toHaveBeenCalled();
});

test('the reason goes away on Escape, on blur, and after six seconds', async () => {
  const pill = await closedPill();
  fireEvent.click(pill);
  fireEvent.keyDown(pill, { key: 'Escape' });
  expect(screen.queryByRole('status')).toBeNull();

  fireEvent.click(pill);
  expect(screen.getByRole('status')).toBeTruthy();
  fireEvent.blur(pill);
  expect(screen.queryByRole('status')).toBeNull();

  vi.useFakeTimers();
  fireEvent.click(pill);
  expect(screen.getByRole('status')).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(5900);
  });
  expect(screen.getByRole('status')).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(200);
  });
  expect(screen.queryByRole('status')).toBeNull();
  expect(port.connect).not.toHaveBeenCalled();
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

test('active voice has independent mute and hang-up buttons', () => {
  port.active = true;
  port.fetch.mockResolvedValue(4100);
  render(<VoicePill />);
  fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
  expect(port.toggle).toHaveBeenCalledOnce();
  expect(port.disconnect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'End voice session' }));
  expect(port.disconnect).toHaveBeenCalledOnce();
});

test('a taken voice port is named, and the control opens by itself once it is free', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const taken =
    'Voice isn’t available: another program on the Station’s computer uses port 3143. Close it, then try again.';
  port.fetch.mockRejectedValue(
    Object.assign(new Error(taken), { code: 'voice_port_unavailable' }),
  );
  render(<VoicePill />);
  await waitFor(() =>
    expect(screen.getByTestId('voice-pill').getAttribute('title')).toBe(taken),
  );
  fireEvent.click(screen.getByTestId('voice-pill'));
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe(taken),
  );
  expect(port.connect).not.toHaveBeenCalled();
  port.fetch.mockResolvedValue(3143);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(screen.getByTestId('voice-pill').getAttribute('aria-disabled')).toBe(
    null,
  );
});

test('trying again starts voice when the port is free by then', async () => {
  port.fetch.mockRejectedValueOnce(
    Object.assign(new Error('taken'), { code: 'voice_port_unavailable' }),
  );
  render(<VoicePill />);
  await waitFor(() =>
    expect(screen.getByTestId('voice-pill').getAttribute('title')).toBe(
      'taken',
    ),
  );
  port.fetch.mockResolvedValue(3143);
  fireEvent.click(screen.getByTestId('voice-pill'));
  await waitFor(() => expect(port.connect).toHaveBeenCalledTimes(1));
});
