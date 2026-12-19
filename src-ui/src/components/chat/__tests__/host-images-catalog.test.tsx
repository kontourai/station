// @vitest-environment jsdom

import type { ChatHostImageMap } from '@kontourai/station-contracts/chat-host-images';
import type { FeaturePreview } from '@kontourai/station-sdk';
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const HOST = 'https://station-a.test';
const PEER = 'https://station-b.test';

vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useApiBase: () => ({ apiBase: HOST }),
}));

import type { StationConnection } from '../../../connections/station-connection';
import { PreviewProvider } from '../../../contexts/PreviewContext';
import { ConversationConnectionProvider } from '../../conversation/ConversationConnectionContext';
import { resetAttachmentObjectUrls } from '../attachment-object-urls';
import { HostImagesContext, settledHostImages } from '../HostImagesContext';
import { MarkdownRenderer } from '../MarkdownRenderer';

/**
 * chat-host-images through the real catalog read (useSurfaceVisibilityFlags
 * and useFeaturePreviewsQuery over fetch), not a mocked flag set: what an
 * enabled, graduated or transitional catalog entry does to a client of this
 * version, and that a chat on another Station follows that Station's choice,
 * the Station its stored copies are fetched from. A graduated Station serves
 * a `graduated` entry carrying its Chat images from the host setting; an older
 * one serves its preview entry. The client reads either the same way.
 */

const REF = `sha256-${'c'.repeat(64)}`;
const PATH = '/srv/work/comparison.png';
const MAP: ChatHostImageMap = {
  images: {
    [PATH]: { blobRef: REF, mimeType: 'image/png', name: 'comparison.png' },
  },
  refused: {},
};

type Entry = Pick<FeaturePreview, 'id' | 'enabled'> &
  Partial<Pick<FeaturePreview, 'graduated' | 'transitional'>>;

let catalogs: Record<string, Entry[]>;
let reads: string[];

const peerScope = {
  apiBase: PEER,
  authorityKey: 'station-b',
  isCurrent: () => true,
};
const hostScope = {
  apiBase: HOST,
  authorityKey: 'station-a',
  isCurrent: () => true,
};

function peerStation(): StationConnection {
  return {
    routeKind: 'relay',
    requestScope: peerScope,
    runtimeKey: 'station-b',
    isCurrent: () => true,
    capabilities: { attachmentRead: { state: 'allowed' } },
  } as unknown as StationConnection;
}

function renderReply(connection?: 'peer') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const row = (
    <HostImagesContext.Provider value={settledHostImages(MAP)}>
      <MarkdownRenderer>{`Result: ![sizing](${PATH})`}</MarkdownRenderer>
    </HostImagesContext.Provider>
  );
  const view = render(
    <QueryClientProvider client={client}>
      <PreviewProvider>
        {connection === 'peer' ? (
          <ConversationConnectionProvider
            value={{
              apiBase: PEER,
              requestScope: peerScope,
              station: peerStation(),
            }}
          >
            {row}
          </ConversationConnectionProvider>
        ) : (
          row
        )}
      </PreviewProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

const json = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), {
    headers: { 'Content-Type': 'application/json' },
  });

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  _setApiBase(HOST);
  setClientCredentialResolver((selector) => {
    const scope = String(selector?.url).startsWith(PEER)
      ? peerScope
      : hostScope;
    return {
      origin: scope.apiBase,
      credential: 'fixture',
      requestAuthority: scope,
    };
  });
  catalogs = { [HOST]: [], [PEER]: [] };
  reads = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input);
      reads.push(url);
      const base = url.startsWith(PEER) ? PEER : HOST;
      if (url === `${base}/api/feature-previews`) return json(catalogs[base]);
      if (url === `${base}/api/attachments/${REF}`)
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      return new Response('not found', { status: 404 });
    }),
  );
  Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:host-image'),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  resetAttachmentObjectUrls();
  vi.unstubAllGlobals();
});

/**
 * The catalog has answered and the row has rendered and run its effects
 * with it: whatever it shows (and fetches) now is the settled outcome.
 */
async function catalogSettled(client: QueryClient, base: string) {
  await waitFor(() => expect(reads).toContain(`${base}/api/feature-previews`));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await act(async () => {});
}

/** The legacy `<img>` has the same alt text, so wait for the stored copy. */
async function storedCopyShown() {
  await waitFor(() =>
    expect(screen.getByAltText('sizing').getAttribute('src')).toBe(
      'blob:host-image',
    ),
  );
}

describe('host images and the Feature Preview catalog', () => {
  test('an enabled entry in the host catalog shows the stored copy, fetched from the host', async () => {
    catalogs[HOST] = [{ id: 'chat-host-images', enabled: true }];
    renderReply();
    await storedCopyShown();
    expect(reads).toContain(`${HOST}/api/attachments/${REF}`);
  });

  test('an operator opt-out in the host catalog keeps the old rendering and fetches no copy', async () => {
    catalogs[HOST] = [{ id: 'chat-host-images', enabled: false }];
    const { container, client } = renderReply();
    await catalogSettled(client, HOST);
    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe(PATH),
    );
    expect(reads).not.toContain(`${HOST}/api/attachments/${REF}`);
  });

  test('a graduated, enabled entry still shows already-stored copies to this client', async () => {
    catalogs[HOST] = [
      { id: 'chat-host-images', enabled: true, graduated: true },
    ];
    renderReply();
    await storedCopyShown();
  });

  test('a graduated entry the operator turned off in Settings keeps the old rendering and fetches no copy', async () => {
    catalogs[HOST] = [
      { id: 'chat-host-images', enabled: false, graduated: true },
    ];
    const { container, client } = renderReply();
    await catalogSettled(client, HOST);
    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe(PATH),
    );
    expect(reads).not.toContain(`${HOST}/api/attachments/${REF}`);
  });

  test('a chat on a graduated Station follows that Station’s setting through its graduated entry', async () => {
    catalogs[HOST] = [
      { id: 'chat-host-images', enabled: false, graduated: true },
    ];
    catalogs[PEER] = [
      { id: 'chat-host-images', enabled: true, graduated: true },
    ];
    renderReply('peer');
    await storedCopyShown();
    expect(reads).toContain(`${PEER}/api/attachments/${REF}`);
    expect(reads).not.toContain(`${HOST}/api/attachments/${REF}`);
  });

  test('a chat on a graduated Station whose setting is off keeps the old rendering while this host is on', async () => {
    catalogs[HOST] = [
      { id: 'chat-host-images', enabled: true, graduated: true },
    ];
    catalogs[PEER] = [
      { id: 'chat-host-images', enabled: false, graduated: true },
    ];
    const { container, client } = renderReply('peer');
    await catalogSettled(client, PEER);
    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe(PATH),
    );
    expect(reads.filter((url) => url.includes('/api/attachments/'))).toEqual(
      [],
    );
  });

  test('a transitional entry is dropped by the SDK, so this client would stop showing stored copies', async () => {
    catalogs[HOST] = [
      { id: 'chat-host-images', enabled: true, transitional: true },
    ];
    const { container, client } = renderReply();
    await catalogSettled(client, HOST);
    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe(PATH),
    );
    expect(reads).not.toContain(`${HOST}/api/attachments/${REF}`);
  });

  // An older Station, from before the graduation, still answers with its
  // preview entry (no `graduated` marker): these two cover that remote.
  test('a chat on another Station shows its stored copy when that Station has the preview on, whatever this host chose', async () => {
    catalogs[HOST] = [{ id: 'chat-host-images', enabled: false }];
    catalogs[PEER] = [{ id: 'chat-host-images', enabled: true }];
    renderReply('peer');
    await storedCopyShown();
    expect(reads).toContain(`${PEER}/api/feature-previews`);
    expect(reads).toContain(`${PEER}/api/attachments/${REF}`);
    expect(reads).not.toContain(`${HOST}/api/attachments/${REF}`);
  });

  test('a chat on another Station that opted out keeps the old rendering even while this host has the preview on', async () => {
    catalogs[HOST] = [{ id: 'chat-host-images', enabled: true }];
    catalogs[PEER] = [{ id: 'chat-host-images', enabled: false }];
    const { container, client } = renderReply('peer');
    await catalogSettled(client, PEER);
    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe(PATH),
    );
    expect(reads.filter((url) => url.includes('/api/attachments/'))).toEqual(
      [],
    );
  });
});
