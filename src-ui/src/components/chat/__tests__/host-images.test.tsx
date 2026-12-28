// @vitest-environment jsdom

import {
  type ChatHostImageMap,
  hostImagePathFromDestination,
} from '@kontourai/station-contracts/chat-host-images';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { authenticatedFetch, flags } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  flags: { current: new Set<string>() },
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  authenticatedFetch,
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flags.current,
}));

import ReactMarkdown from 'react-markdown';
import { hostImagePaths } from '../../../../../src-server/services/orchestration/host-image-capture';
import { PreviewProvider } from '../../../contexts/PreviewContext';
import { resetAttachmentObjectUrls } from '../attachment-object-urls';
import {
  HostImagesContext,
  type HostImagesView,
  STREAMING_HOST_IMAGES,
  settledHostImages,
} from '../HostImagesContext';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { chatUrlTransform, HOST_IMAGE_SRC_PREFIX } from '../markdown-images';

/**
 * chat-host-images in an assistant row: the stored copy when Station kept
 * one, the reason when it refused, a pending note while streaming, and the
 * unchanged old behaviour while the preview is off.
 */

const REF = `sha256-${'b'.repeat(64)}`;
const PATH = '/tmp/station-icon-comparison.png';
const MAP: ChatHostImageMap = {
  images: {
    [PATH]: {
      blobRef: REF,
      mimeType: 'image/png',
      name: 'station-icon-comparison.png',
    },
  },
  refused: { '/etc/passwd.png': 'outside-allowed-roots' },
};

function renderRow(markdown: string, view: HostImagesView | null) {
  // A host chat reads the mocked host flags; the query client is the one a
  // chat on another Station would read its own catalog through.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <HostImagesContext.Provider value={view}>
          <MarkdownRenderer>{markdown}</MarkdownRenderer>
        </HostImagesContext.Provider>
      </PreviewProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  flags.current = new Set(['chat-host-images']);
  authenticatedFetch.mockReset();
  Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:host-image'),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => resetAttachmentObjectUrls());

describe('host images in a reply', () => {
  test('a captured path renders the stored copy, fetched with the session credential', async () => {
    authenticatedFetch.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    );
    renderRow(
      `Before and after: ![Before and after icon sizing](${PATH})`,
      settledHostImages(MAP),
    );
    const image = await screen.findByAltText('Before and after icon sizing');
    expect(image.getAttribute('src')).toBe('blob:host-image');
    expect(authenticatedFetch).toHaveBeenCalledWith(
      `http://station.test/api/attachments/${REF}`,
      { requestScope: undefined, signal: expect.any(AbortSignal) },
    );
    expect(
      screen.getByRole('button', {
        name: 'Preview Before and after icon sizing',
      }),
    ).toBeTruthy();
  });

  test('paths with a space, a literal % and non-ASCII find the copy the server keyed', async () => {
    // The raw destinations as the reply wrote them; the server keys each with
    // the shared helper, the client sees the renderer's percent-encoded src.
    const raw = ['/tmp/a b.png', '/tmp/100%.png', '/tmp/caf\u00e9 \u56fe.png'];
    const map: ChatHostImageMap = { images: {}, refused: {} };
    raw.forEach((destination, index) => {
      const key = hostImagePathFromDestination(destination);
      if (!key) throw new Error(`no key for ${destination}`);
      map.images[key] = {
        blobRef: `sha256-${String(index).repeat(64)}`,
        mimeType: 'image/png',
        name: `${index}.png`,
      };
    });
    authenticatedFetch.mockImplementation(
      async () => new Response(new Uint8Array([1]), { status: 200 }),
    );
    renderRow(
      raw
        .map((destination, index) => `![img${index}](<${destination}>)`)
        .join('\n\n'),
      settledHostImages(map),
    );
    for (const index of [0, 1, 2])
      expect(
        (await screen.findByAltText(`img${index}`)).getAttribute('src'),
      ).toBe('blob:host-image');
    expect(screen.queryByRole('note')).toBeNull();
  });

  test('a placeholder written by the reply itself is blanked by react-markdown default transform (an unknown scheme), so no lookup or fetch happens', () => {
    const { container } = renderRow(
      `![x](${HOST_IMAGE_SRC_PREFIX}${encodeURIComponent(PATH)})`,
      settledHostImages(MAP),
    );
    expect(container.querySelector('img')?.getAttribute('src') ?? '').toBe('');
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  test('a file: URL resolves to the same stored copy', async () => {
    authenticatedFetch.mockResolvedValueOnce(
      new Response(new Uint8Array([1]), { status: 200 }),
    );
    renderRow(`![shot](file://${PATH})`, settledHostImages(MAP));
    expect((await screen.findByAltText('shot')).getAttribute('src')).toBe(
      'blob:host-image',
    );
  });

  test.each([
    ['C:\\Users\\maya\\pic.png', 'C:\\Users\\maya\\pic.png'],
    ['C:/Users/maya/pic.png', 'C:/Users/maya/pic.png'],
    ['<C:\\Users\\Maya Lee\\pic.png>', 'C:\\Users\\Maya Lee\\pic.png'],
    ['C:\\dev\\.work\\_shots\\pic.png', 'C:\\dev\\.work\\_shots\\pic.png'],
    ['C:\\\\dev\\\\.work\\\\pic.png', 'C:\\dev\\.work\\pic.png'],
    ['file:///C:/Users/maya/pic.png', 'C:/Users/maya/pic.png'],
  ])(
    'a Windows path (%s) shows the copy Station kept',
    async (written, path) => {
      // The key is the one Station's own reader of the reply gives it.
      expect(hostImagePaths([`![shot](${written})`])).toEqual([path]);
      authenticatedFetch.mockImplementation(
        async () => new Response(new Blob(['png'], { type: 'image/png' })),
      );
      const map: ChatHostImageMap = {
        images: {
          [path]: { blobRef: REF, mimeType: 'image/png', name: 'pic' },
        },
        refused: {},
      };
      renderRow(`![shot](${written})`, settledHostImages(map));
      expect((await screen.findByAltText('shot')).getAttribute('src')).toBe(
        'blob:host-image',
      );
      expect(authenticatedFetch).toHaveBeenCalledOnce();
      expect(String(authenticatedFetch.mock.calls[0]?.[0])).toBe(
        `http://station.test/api/attachments/${REF}`,
      );
    },
  );

  test('a Windows path Station kept no copy of says why, and nothing asks for the file', () => {
    const path = 'C:\\dev\\.work\\pic.png';
    renderRow(
      `![shot](${path}) and ![other](C:/other.png)`,
      settledHostImages({ images: {}, refused: { [path]: 'windows-folder' } }),
    );
    expect(
      screen.getAllByText(/Image not available on this device/),
    ).toHaveLength(2);
    expect(
      screen.getByText(/pictures on this computer's own drives/),
    ).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  test.each([
    '\\\\server\\share\\x.png',
    '\\\\\\\\server\\\\share\\\\x.png',
    '//server/share/x.png',
    'file://server/share/x.png',
    'file:////server/share/x.png',
    'javascript:alert(1)/x.png',
  ])('%s reaches no other computer and runs nothing', (written) => {
    for (const view of [settledHostImages(MAP), null]) {
      const { container, unmount } = renderRow(`![shot](${written})`, view);
      const src = container.querySelector('img')?.getAttribute('src') ?? '';
      const asked = new URL(src, 'http://station.test/chat');
      expect([asked.protocol, asked.host]).toEqual(
        src.startsWith(HOST_IMAGE_SRC_PREFIX)
          ? ['station-host-image:', '']
          : ['http:', 'station.test'],
      );
      unmount();
    }
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  test('a refused path says why, and never renders an <img> at the host path', () => {
    const { container } = renderRow(
      '![key](/etc/passwd.png)',
      settledHostImages(MAP),
    );
    expect(screen.getByRole('note').textContent).toContain(
      "Image not available on this device: it is outside this chat's working folder and temporary folder.",
    );
    expect(container.querySelector('img')).toBeNull();
  });

  test('a path with no record says it is not available; while streaming it says it is coming', () => {
    const settled = renderRow(
      '![x](/tmp/other.png)',
      settledHostImages(undefined),
    );
    expect(screen.getByRole('note').textContent).toContain(
      'Image not available on this device',
    );
    settled.unmount();
    renderRow('![x](/tmp/other.png)', STREAMING_HOST_IMAGES);
    expect(screen.getByRole('note').textContent).toBe(
      'Image appears when the reply finishes.',
    );
  });

  test('a stored copy the device cannot fetch becomes the chip, not a broken image', async () => {
    authenticatedFetch.mockResolvedValueOnce(
      new Response(null, { status: 404 }),
    );
    const { container } = renderRow(
      `![sizing](${PATH})`,
      settledHostImages(MAP),
    );
    await waitFor(() =>
      expect(screen.getByRole('note').textContent).toContain(
        'Station could not send its stored copy.',
      ),
    );
    expect(container.querySelector('img')).toBeNull();
  });

  test('preview off: the old rendering, with no fetch and no chip', () => {
    flags.current = new Set();
    const { container } = renderRow(
      `![sizing](${PATH})`,
      settledHostImages(MAP),
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe(PATH);
    expect(screen.queryByRole('note')).toBeNull();
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  test('outside an assistant row nothing changes', () => {
    const { container } = renderRow(`![sizing](${PATH})`, null);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(PATH);
  });

  test('the URL transform never lets a file: URL through, only an inert placeholder', () => {
    const img = { tagName: 'img' } as Parameters<typeof chatUrlTransform>[2];
    const a = { tagName: 'a' } as Parameters<typeof chatUrlTransform>[2];
    expect(chatUrlTransform(`file://${PATH}`, 'src', img)).toBe(
      `${HOST_IMAGE_SRC_PREFIX}${encodeURIComponent(PATH)}`,
    );
    expect(chatUrlTransform(`file://${PATH}`, 'href', a)).toBe('');
    expect(chatUrlTransform('file:///etc/passwd', 'src', img)).toBe('');
  });

  test('a renderer without MarkdownImage, given the same transform, emits no file: image', () => {
    const { container } = render(
      <ReactMarkdown urlTransform={chatUrlTransform}>
        {`![shot](file://${PATH})`}
      </ReactMarkdown>,
    );
    const src = container.querySelector('img')?.getAttribute('src') ?? '';
    expect(src.startsWith('file:')).toBe(false);
    expect(src.startsWith(HOST_IMAGE_SRC_PREFIX)).toBe(true);
  });

  test('a Windows path is never a link or an image address of its own', () => {
    const { container } = renderRow(
      '![shot](C:\\dev\\pic.png) [open](C:\\dev\\pic.png)',
      null,
    );
    expect(container.querySelector('img')?.getAttribute('src') ?? '').toBe('');
    expect(container.querySelector('a')?.getAttribute('href') ?? '').toBe('');
  });

  test('outside an assistant row, a file: image still renders blank, as before', () => {
    const { container } = renderRow(`![shot](file://${PATH})`, null);
    expect(container.querySelector('img')?.getAttribute('src') ?? '').toBe('');
  });
});
