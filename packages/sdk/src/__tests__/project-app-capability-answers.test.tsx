// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readProjectSettingsCapabilities } from '../client/projects';
import { resetPublicStationCapabilities } from '../publicStationCapabilities';
import {
  usePluginLayoutAppsCapability,
  usePluginPaneAppsCapability,
} from '../query-domains/personalLayouts';

vi.mock('../api', () => ({ _getApiBase: async () => 'http://station.test' }));

const answer = (capabilities: Record<string, boolean>) =>
  new Response(
    JSON.stringify({
      schemaVersion: 1,
      environmentId: '00000000-0000-4000-8000-000000000000',
      authentication: { scheme: 'bearer', protocolVersion: 1 },
      transports: { http: 1, sse: 1, websocket: 1 },
      compatibility: {
        serverVersion: '0.1.11',
        protocolVersion: 3,
        minClientProtocol: 1,
        capabilities: { remoteAuth: 1, devicePairing: 1, environmentProof: 1 },
      },
      capabilities,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
const noAnswer = async () => new Response('busy', { status: 503 });
const request = vi.fn<() => Promise<Response>>();

beforeEach(() => {
  request.mockReset();
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetPublicStationCapabilities();
});

test('a failed read of the project settings is an error, and the next one asks Station again', async () => {
  request.mockImplementationOnce(noAnswer);
  await expect(
    readProjectSettingsCapabilities('http://station.test'),
  ).rejects.toThrow("Station didn't say which project settings it supports.");
  request.mockImplementation(async () =>
    answer({ projectAgentInstructions: true, projectViewPreferences: true }),
  );
  await expect(
    readProjectSettingsCapabilities('http://station.test'),
  ).resolves.toEqual({ instructions: true, views: true });
  expect(request).toHaveBeenCalledTimes(2);
});

test('an older Station answers no', async () => {
  request.mockImplementation(async () => answer({}));
  await expect(
    readProjectSettingsCapabilities('http://station.test'),
  ).resolves.toEqual({ instructions: false, views: false });
});

test.each([
  ['pane', usePluginPaneAppsCapability, 'pluginPaneApps'],
  ['layout', usePluginLayoutAppsCapability, 'pluginLayoutApps'],
] as const)(
  '%s apps: a failed read claims nothing and is asked again by itself',
  async (_kind, useCapability, flag) => {
    request.mockImplementation(async () => answer({ [flag]: true }));
    request.mockImplementationOnce(noAnswer);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useCapability(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data).toBe(true), {
      timeout: 10_000,
    });
    unmount();
    client.clear();
  },
  15_000,
);
