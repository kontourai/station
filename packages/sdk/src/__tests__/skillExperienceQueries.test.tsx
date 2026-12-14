// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api';
import { StationRequestAuthorityError } from '../client/http';
import {
  useSkillExperienceInventoryQuery,
  useSkillExperienceSessionQuery,
} from '../query-domains/skillExperiences';

afterEach(() => {
  cleanup();
  _setApiBase('');
  vi.unstubAllGlobals();
});

const session = { current: null, history: [], hasMore: false };
const inventory = { experiences: [], diagnostics: [] };

function openSkills() {
  _setApiBase('http://first.test');
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const data = url.pathname.endsWith('/skills/experiences')
      ? inventory
      : session;
    return Response.json({ success: true, data });
  });
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { result } = renderHook(
    () => ({
      inventory: useSkillExperienceInventoryQuery(),
      session: useSkillExperienceSessionQuery('thread-1'),
    }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  return { result, client, fetch };
}

test('switching Stations while loading the skill client cannot retarget the reads', async () => {
  const { result, client, fetch } = openSkills();
  _setApiBase('http://second.test');
  await waitFor(() => {
    expect(result.current.session.isFetching).toBe(false);
    expect(result.current.inventory.isFetching).toBe(false);
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(result.current.session.error).toBeInstanceOf(
    StationRequestAuthorityError,
  );
  expect(result.current.inventory.error).toBeInstanceOf(
    StationRequestAuthorityError,
  );
  expect(
    client.getQueryState(['skills', 'experiences', 'inventory']),
  ).toMatchObject({ status: 'error', data: undefined });
  expect(
    client.getQueryState([
      'skills',
      'experiences',
      'session',
      'thread-1',
      null,
    ]),
  ).toMatchObject({ status: 'error', data: undefined });
});

test('the active Station supplies the inventory and recorded session', async () => {
  const { result } = openSkills();
  await waitFor(() => {
    expect(result.current.session.data).toEqual(session);
    expect(result.current.inventory.data).toEqual(inventory);
  });
});
