/**
 * @vitest-environment jsdom
 */

import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { SessionPickerModal } from '../components/modals/SessionPickerModal';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  _setApiBase('');
});
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({ matches: false }),
  });
});

const conversation = {
  id: 'conversation-beta',
  source: 'runtime',
  agentSlug: 'codex',
  projectSlug: 'beta',
  title: 'Codex Beta history',
  model: 'gpt-5-codex',
  createdAt: '2026-08-02T12:00:00.000Z',
  updatedAt: '2026-08-02T12:01:00.000Z',
  messageCount: 1,
  mutable: false,
};

function openPicker(...responses: Response[]) {
  _setApiBase('https://station.example.test');
  vi.stubGlobal('fetch', async (request: RequestInfo | URL) => {
    const url = new URL(
      request instanceof Request ? request.url : request.toString(),
    );
    const response = responses.shift();
    if (url.pathname !== '/api/conversations' || !response) {
      throw new Error(`Unexpected inventory request: ${url}`);
    }
    return response;
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <SessionPickerModal
        isOpen
        onClose={onClose}
        onSelect={onSelect}
        agents={[{ slug: 'codex', name: 'Codex' }]}
        projects={[{ slug: 'beta', name: 'Beta Project' }]}
      />
    </QueryClientProvider>,
  );
  return { onSelect, onClose, client };
}

function inventory() {
  return Response.json({
    success: true,
    data: { items: [conversation], hasMore: false },
  });
}

function unavailable() {
  return Response.json(
    { success: false, error: 'inventory unavailable' },
    { status: 503 },
  );
}

describe('SessionPickerModal', () => {
  test('uses canonical inventory and restores the selected conversation project', async () => {
    const { onSelect, onClose } = openPicker(inventory());
    const row = await screen.findByRole('button', {
      name: /Codex Beta history/,
    });
    expect(screen.getByText('Codex · Beta Project')).toBeTruthy();
    expect(screen.getByText('1 message')).toBeTruthy();
    expect(screen.getByText('Partial chat history')).toBeTruthy();
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining(conversation),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  test('keeps the search while selecting a chat from an older runtime page', async () => {
    const older = {
      ...conversation,
      id: 'continued-chat',
      title: 'Earlier review',
      archived: true,
      delegated: true,
    };
    const { onSelect } = openPicker(
      Response.json({
        success: true,
        data: {
          items: [conversation],
          hasMore: true,
          nextCursor: 'more',
          fileHistoryAvailable: true,
        },
      }),
      Response.json({
        success: true,
        data: {
          items: [older],
          hasMore: false,
          fileHistoryAvailable: true,
        },
      }),
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Earlier' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Older chats' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /Earlier review/ }),
    );
    expect(screen.getByDisplayValue('Earlier')).toBe(field);
    expect(screen.queryByText('Partial chat history')).toBeNull();
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining(older));
    expect(screen.queryByRole('button', { name: 'Older chats' })).toBeNull();
  });

  test('retries a failed inventory read without closing the picker or losing the search', async () => {
    const { onClose } = openPicker(unavailable(), inventory());
    const search = screen.getByRole('textbox');
    fireEvent.change(search, { target: { value: 'Beta' } });
    expect((await screen.findByRole('alert')).textContent).toContain(
      "Couldn't load chats",
    );
    expect(screen.queryByText('No conversations found')).toBeNull();
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByText(conversation.title)).toBeTruthy();
    expect(screen.getByDisplayValue('Beta')).toBe(search);
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  test('keeps the last successful inventory usable when a refresh fails', async () => {
    const { client, onSelect } = openPicker(inventory(), unavailable());
    await screen.findByText(conversation.title);
    await client.invalidateQueries();
    await screen.findByRole('button', { name: 'Refresh' });
    fireEvent.click(screen.getByRole('button', { name: /Codex Beta history/ }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining(conversation),
    );
  });
});
