/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api-core';
import { StationHttpError, setClientCredentialResolver } from '../client/http';
import { downloadMediaTools } from '../client/media-tools';
import { applyProjectLayout } from '../client/projects';
import {
  useReconnectIntegrationMutation,
  useSetIntegrationEnabledMutation,
} from '../query-domains/catalog';
import { useRunnerCapacity } from '../query-domains/fleetPlacement';
import { requestPluginRegistryInstallAction } from '../query-domains/plugin-mutations';
import { useUpdateProjectMutation } from '../query-domains/workspaceProjectMutations';
import { changeToolLibrary } from '../tool-library';

afterEach(() => {
  _setApiBase('');
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('writes keep the Station’s explicit refusal, including its reason, through the SDK', async () => {
  const apiBase = 'https://station.test';
  const scope = { apiBase, authorityKey: 'owner' };
  _setApiBase(apiBase);
  setClientCredentialResolver(() => ({
    origin: apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  const message = 'The selection changed.';
  const code = 'selection-changed';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        { success: false, error: message, code, persisted: false },
        { status: 409 },
      ),
    ),
  );
  const client = new QueryClient();
  const { result, unmount } = renderHook(
    () => ({
      check: useReconnectIntegrationMutation(),
      toggle: useSetIntegrationEnabledMutation(),
      capacity: useRunnerCapacity(scope).update,
      project: useUpdateProjectMutation(),
    }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const writes = {
    install: () => requestPluginRegistryInstallAction('docs', 'install'),
    remove: () => requestPluginRegistryInstallAction('docs', 'uninstall'),
    download: () =>
      downloadMediaTools(apiBase, { consent: true }, { requestScope: scope }),
    attach: () =>
      changeToolLibrary({ apiBase }, '/attachments', {
        expectedActor: 'owner',
        source: {
          id: 'docs',
          instanceId: 'd13fec3c-ab04-467f-b558-2c3adb0bc299',
        },
        agents: [{ slug: 'helper' }],
      }),
    capacity: () =>
      result.current.capacity.mutateAsync({
        expectedRevision: 1,
        maxConcurrent: 2,
        draining: false,
      }),
    check: () => result.current.check.mutateAsync('docs'),
    toggle: () =>
      result.current.toggle.mutateAsync({ id: 'docs', enabled: true }),
    addView: () =>
      applyProjectLayout(apiBase, 'project', 'plugin:docs:docs', {
        requestScope: scope,
      }),
    showView: () =>
      result.current.project.mutateAsync({
        slug: 'project',
        requestScope: scope,
        views: { hidden: [] },
      }),
  };
  try {
    for (const [name, write] of Object.entries(writes)) {
      await act(async () => {
        const answer = write();
        await expect
          .soft(answer, name)
          .rejects.toBeInstanceOf(StationHttpError);
        await expect.soft(answer, name).rejects.toMatchObject({
          status: 409,
          code,
          persisted: false,
          message,
        });
      });
    }
  } finally {
    unmount();
    client.clear();
  }
});
