import { beforeEach, describe, expect, test, vi } from 'vitest';
import { pinnedOrWebviewUpload } from '../pinnedUpload';
import { invokeTauri } from '../tauriInvoke';

let target = 'macos';
vi.mock('../tauriInvoke', () => ({ invokeTauri: vi.fn() }));
vi.mock('../../PlatformProfileContext', () => ({
  resolvedPlatformTarget: async () => target,
}));

const request = {
  url: 'https://127.0.0.1:4100/api/orchestration/attachment-staging/stage-1',
  grant: 'G'.repeat(43),
  dataUrl: 'data:text/plain;base64,aGk=',
};

describe('attachment uploads for a Station on the pinned listener', () => {
  beforeEach(() => {
    target = 'macos';
    vi.mocked(invokeTauri).mockReset();
  });

  test('the desktop shell uploads a pinned Station and the response is the host’s', async () => {
    const fallback = vi.fn();
    vi.mocked(invokeTauri).mockResolvedValueOnce({
      status: 200,
      body: '{"stageId":"stage-1"}',
    });
    const progress: unknown[] = [];
    const response = await pinnedOrWebviewUpload(fallback)({
      ...request,
      onProgress: (value) => progress.push(value),
    });
    expect(invokeTauri).toHaveBeenCalledExactlyOnceWith(
      'station_native_attachment_upload',
      request,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ stageId: 'stage-1' });
    expect(progress).toEqual([{ loaded: 27, total: 27 }]);
    expect(fallback).not.toHaveBeenCalled();
  });

  test('every other Station keeps the webview’s own upload', async () => {
    const answer = new Response('{}');
    const fallback = vi.fn(async () => answer);
    vi.mocked(invokeTauri).mockRejectedValueOnce({ code: 'upload_not_pinned' });
    expect(await pinnedOrWebviewUpload(fallback)(request)).toBe(answer);
    expect(fallback).toHaveBeenCalledOnce();
  });

  test('a phone app or browser never asks the shell', async () => {
    const fallback = vi.fn(async () => new Response('{}'));
    for (const other of ['ios', 'android', 'web']) {
      target = other;
      await pinnedOrWebviewUpload(fallback)(request);
    }
    expect(invokeTauri).not.toHaveBeenCalled();
    expect(fallback).toHaveBeenCalledTimes(3);
  });

  test('a pinned upload that fails is not retried by the webview', async () => {
    const fallback = vi.fn();
    vi.mocked(invokeTauri).mockRejectedValueOnce({ code: 'transport_tls' });
    await expect(pinnedOrWebviewUpload(fallback)(request)).rejects.toEqual({
      code: 'transport_tls',
    });
    expect(fallback).not.toHaveBeenCalled();
  });
});
