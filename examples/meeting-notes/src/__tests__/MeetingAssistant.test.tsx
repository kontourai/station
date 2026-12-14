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
