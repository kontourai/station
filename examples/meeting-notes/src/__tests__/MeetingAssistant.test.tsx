/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MeetingAssistant } from '../MeetingAssistant';

const showToast = vi.fn();
const dismissToast = vi.fn();
vi.mock('@kontourai/station-sdk', () => ({
  useToast: () => ({ showToast, dismissToast }),
}));

const upload = vi.fn();
vi.mock('@kontourai/station-sdk/client', () => ({
  transcribeAudio: (...args: unknown[]) => upload(...args),
}));

function stream(audio = true) {
  const track = {
    stop: vi.fn(),
    readyState: 'live',
    onended: undefined as undefined | (() => void),
  };
  return {
    track,
    getTracks: () => [track],
    getAudioTracks: () => (audio ? [track] : []),
  };
}
const mic = vi.fn();
const share = vi.fn();
const appended = vi.fn();
function presence(id?: string) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent('station:meeting', {
        detail: { call: id ? { id, service: 'Zoom' } : null },
      }),
    );
  });
}
const recognized = {
  status: 'transcribed',
  segments: [{ text: 'Test phrase', startMs: 4000 }],
};
function mount() {
  return render(
    <MeetingAssistant apiBase="https://station.example" onAppend={appended} />,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal(
    'MediaRecorder',
    class {
      state = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable?: (e: { data: Blob }) => void;
      onstop?: () => void;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        Promise.resolve().then(() => {
          this.ondataavailable?.({ data: new Blob(['audio']) });
          this.onstop?.();
        });
      }
    },
  );
  vi.stubGlobal('navigator', {
    mediaDevices: { getDisplayMedia: share, getUserMedia: mic },
  });
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:test');
      static revokeObjectURL = vi.fn();
    },
  );
  upload.mockResolvedValue(recognized);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test('watch requires opt-in, deduplicates dismissed calls and stops after a sustained departure', async () => {
  const remote = stream();
  const local = stream();
  share.mockResolvedValue(remote);
  mic.mockResolvedValue(local);
  mount();
  presence('a');
  expect(screen.queryByText('Dismiss')).toBeNull();
  fireEvent.click(screen.getByLabelText('Watch for meetings'));
  presence('a');
  fireEvent.click(screen.getByText('Dismiss'));
  presence('a');
  expect(screen.queryByText('Dismiss')).toBeNull();
  presence('b');
  expect(share).not.toHaveBeenCalled();
  expect(mic).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByText('Record until I leave'));
  });
  presence();
  await act(() => vi.advanceTimersByTimeAsync(11000));
  presence('b');
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(local.track.stop).not.toHaveBeenCalled();
  presence();
  await act(() => vi.advanceTimersByTimeAsync(12000));
  expect(remote.track.stop).toHaveBeenCalledOnce();
  expect(local.track.stop).toHaveBeenCalledOnce();
  expect(upload).toHaveBeenCalledTimes(2);
  expect(appended).not.toHaveBeenCalled();
  const search = screen.getByLabelText('Find in conversation');
  fireEvent.change(search, { target: { value: 'missing' } });
  expect(screen.getByText(/No matching lines/)).toBeTruthy();
  fireEvent.change(search, { target: { value: 'Mic' } });
  expect(screen.getAllByText('Test phrase')).toHaveLength(1);
  expect(screen.getByText('0:04')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Mic label'), {
    target: { value: 'Alex' },
  });
  fireEvent.click(screen.getByText('Append all to transcript'));
  expect(appended).toHaveBeenCalledWith(
    '[0:04] Call: Test phrase\n[0:04] Alex: Test phrase',
  );
});

test('rolling capture transcribes complete files, excludes the pause, and ends when sharing stops', async () => {
  const remote = stream();
  share.mockResolvedValue(remote);
  mic.mockResolvedValue(stream());
  mount();
  fireEvent.click(screen.getByLabelText(/Rolling transcript/));
  await act(async () => {
    fireEvent.click(screen.getByText('Record meeting'));
  });
  await act(() => vi.advanceTimersByTimeAsync(30100));
  expect(upload).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Mic · Test phrase')).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByText('Pause'));
  });
  await act(() => vi.advanceTimersByTimeAsync(60000));
  expect(upload).toHaveBeenCalledTimes(4);
  fireEvent.click(screen.getByText('Resume'));
  await act(async () => {
    remote.track.onended?.();
  });
  expect(upload).toHaveBeenCalledTimes(6);
  expect(screen.getByText('Call sharing ended.')).toBeTruthy();
  fireEvent.click(screen.getByText('Append all to transcript'));
  expect(appended.mock.calls[0][0]).toContain('[0:34] Mic: Test phrase');
});

test('a screen with no shared audio releases video and never starts the mic', async () => {
  const video = stream(false);
  share.mockResolvedValue(video);
  mount();
  await act(async () => {
    fireEvent.click(screen.getByText('Record meeting'));
  });
  expect(screen.getByRole('alert').textContent).toContain('No Call audio');
  expect(video.track.stop).toHaveBeenCalledOnce();
  expect(mic).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

test('closing during microphone permission releases shared and late streams, with no upload', async () => {
  const remote = stream();
  const local = stream();
  share.mockResolvedValue(remote);
  let resolve!: (value: typeof local) => void;
  mic.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const view = mount();
  await act(async () => {
    fireEvent.click(screen.getByText('Record meeting'));
  });
  view.unmount();
  expect(remote.track.stop).toHaveBeenCalledOnce();
  await act(async () => resolve(local));
  expect(local.track.stop).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
});

test('failed import remains recoverable, and cancellation discards late recognition', async () => {
  upload.mockResolvedValueOnce({
    status: 'unavailable',
    reason: 'needs-consent',
  });
  mount();
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/Transcribe a recording/), {
      target: { files: [new File(['audio'], 'test.wav')] },
    });
  });
  expect(screen.getByRole('alert').textContent).toContain('Local speech tools');
  let resolve!: (value: typeof recognized) => void;
  upload.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await act(async () => {
    fireEvent.click(screen.getByText('Retry failed audio'));
  });
  fireEvent.click(screen.getByText('Cancel and discard audio'));
  expect(upload.mock.calls[1][2].signal.aborted).toBe(true);
  await act(async () => resolve(recognized));
  expect(screen.queryByText('Append all to transcript')).toBeNull();
  expect(appended).not.toHaveBeenCalled();
});

test('silent and audible tracks are distinguished, then both meters release on pause', async () => {
  const close = vi.fn().mockResolvedValue(undefined);
  let next = 0;
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      close = close;
      resume = async () => {};
      createMediaStreamSource = () => ({ connect: vi.fn() });
      createAnalyser() {
        const level = next++ === 0 ? 0 : 0.5;
        return {
          fftSize: 16,
          getFloatTimeDomainData: (data: Float32Array) => data.fill(level),
        };
      }
    },
  );
  share.mockResolvedValue(stream());
  mic.mockResolvedValue(stream());
  mount();
  await act(async () => {
    fireEvent.click(screen.getByText('Record meeting'));
  });
  await act(() => vi.advanceTimersByTimeAsync(5100));
  expect(
    screen.getByText('Audio detected').parentElement?.textContent,
  ).toContain('Mic');
  expect(
    screen.getByText('No sound detected').parentElement?.textContent,
  ).toContain('Call');
  await act(async () => {
    fireEvent.click(screen.getByText('Pause'));
  });
  expect(close).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Audio detected')).toBeNull();
});

function alerts(permission: NotificationPermission) {
  const created = vi.fn();
  const request = vi.fn().mockResolvedValue('denied');
  const close = vi.fn();
  vi.stubGlobal(
    'Notification',
    class {
      static permission = permission;
      static requestPermission = request;
      close = close;
      constructor(title: string, options: NotificationOptions) {
        created(title, options, this);
      }
    },
  );
  const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  showToast.mockReturnValue('local-toast');
  mount();
  fireEvent.click(screen.getByLabelText('Watch for meetings'));
  return { created, request, close, focus };
}

test('background prompts open the recorder without capturing, and expire with the call', () => {
  const { created, close, focus } = alerts('granted');
  presence('station-only');
  expect(created).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalledOnce();
  presence();
  fireEvent.click(screen.getByLabelText('System notifications'));
  presence('private-call');
  presence('private-call');
  expect(created).toHaveBeenCalledOnce();
  const [title, options, alert] = created.mock.calls[0];
  expect(title).toBe('Record this meeting?');
  expect(JSON.stringify(options)).not.toMatch(/Zoom|private-call/);
  alert.onclick();
  expect(focus).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(screen.getByText('Zoom call detected'));
  expect(close).toHaveBeenCalledOnce();
  expect(share).not.toHaveBeenCalled();
  expect(mic).not.toHaveBeenCalled();
  presence();
  expect(dismissToast).toHaveBeenCalledWith('local-toast');
  alert.onclick();
  expect(focus).toHaveBeenCalledOnce();
  presence('private-call');
  expect(created).toHaveBeenCalledOnce();
  expect(showToast).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText('Dismiss'));
  presence('private-call');
  expect(screen.queryByText('Dismiss')).toBeNull();
  presence('next');
  expect(created).toHaveBeenCalledTimes(2);
  act(() => vi.advanceTimersByTime(45000));
  expect(screen.queryByText('Dismiss')).toBeNull();
  expect(close).toHaveBeenCalledTimes(3);
});

test('denying system notifications keeps the actionable Station prompt and skips media permissions', async () => {
  const { created, request } = alerts('default');
  expect(request).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByLabelText('System notifications'));
  });
  expect(request).toHaveBeenCalledOnce();
  expect(screen.getByText(/Allow notifications in site settings/)).toBeTruthy();
  presence('one');
  const { action } = showToast.mock.calls[0][0];
  expect(action.label).toBe('Open recorder');
  action.onClick();
  expect(document.activeElement).toBe(screen.getByText('Zoom call detected'));
  expect(created).not.toHaveBeenCalled();
  expect(share).not.toHaveBeenCalled();
  expect(mic).not.toHaveBeenCalled();
});

test('foreground calls use only Station and a manual recording suppresses new alerts', async () => {
  const { created } = alerts('granted');
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  fireEvent.click(screen.getByLabelText('System notifications'));
  presence('one');
  expect(created).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('Dismiss'));
  expect(dismissToast).toHaveBeenCalledWith('local-toast');
  share.mockResolvedValue(stream());
  mic.mockResolvedValue(stream());
  await act(async () => {
    fireEvent.click(screen.getByText('Record meeting'));
  });
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  presence('two');
  expect(created).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalledOnce();
});
