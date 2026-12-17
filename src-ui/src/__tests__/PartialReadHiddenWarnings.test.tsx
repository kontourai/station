// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HomeRecentWorkSection,
  type HomeRemoteReadError,
} from '../components/home/HomeRecentWorkSection';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { SessionModelPicker } from '../components/session/SessionModelPicker';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { useHomeWorkLanes } from '../views/home/useHomeWorkLanes';
import { HiddenWarnings } from '../views/settings/HiddenWarnings';

vi.mock(
  '@kontourai/station-sdk',
  async (importOriginal: () => Promise<Record<string, unknown>>) => ({
    ...(await importOriginal()),
    useOrchestrationSessionsQuery: vi.fn(() => ({ data: [] })),
    useProjectsQuery: vi.fn(() => ({ data: [], isSuccess: true })),
  }),
);

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test-authority',
    isCurrent: () => true,
  }),
}));

const hide = { name: 'Hide until it changes' };

function withWarnings(node: ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <HiddenWarningsPreviewContext.Provider value={true}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'partial-read-test',
            observation: null,
          }}
        >
          {node}
          <HiddenWarnings />
        </AuthorityPersistenceContext.Provider>
      </HiddenWarningsPreviewContext.Provider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('the retained model catalog', () => {
  const model = (id: string) => ({ id, name: id.toUpperCase() });
  const picker = (stale: boolean, models = [model('gpt-5.6')]) =>
    withWarnings(
      <SessionModelPicker
        models={models}
        stale={stale}
        currentProviderId="openai"
        connectionLabel="OpenAI"
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );
  const notice = () => screen.queryByText('Model data could not be refreshed');
  const showAgain = {
    name: 'Show again: Models for OpenAI could not be refreshed',
  };

  it('hides until the retained models change, and lists in Settings', () => {
    const { rerender } = render(picker(true));
    fireEvent.click(screen.getByRole('button', hide));
    expect(notice()).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
    // The retained models stay selectable.
    expect(screen.getByText('GPT-5.6')).toBeTruthy();

    rerender(picker(true));
    expect(notice()).toBeNull();

    rerender(picker(true, [model('gpt-5.6'), model('gpt-5.7')]));
    expect(notice()).toBeTruthy();
    expect(screen.queryByRole('button', showAgain)).toBeNull();
  });

  it('a confirmed refresh forgets the choice', () => {
    const { rerender } = render(picker(true));
    fireEvent.click(screen.getByRole('button', hide));
    rerender(picker(false));
    expect(screen.queryByRole('button', showAgain)).toBeNull();
    rerender(picker(true));
    expect(notice()).toBeTruthy();
  });

  it('Settings › Show again brings it back', () => {
    render(picker(true));
    fireEvent.click(screen.getByRole('button', hide));
    fireEvent.click(screen.getByRole('button', showAgain));
    expect(notice()).toBeTruthy();
  });
});

function Home({
  error,
  unavailable = [],
}: {
  error?: HomeRemoteReadError;
  unavailable?: { environmentId: string; environmentName: string }[];
}) {
  const lanes = useHomeWorkLanes([]);
  return (
    <HomeRecentWorkSection
      lanes={lanes}
      workItems={[]}
      workLoading={false}
      workDegraded={false}
      workError={false}
      agents={[]}
      remoteReadError={error}
      remoteUnavailable={unavailable}
      remoteAuthenticationRequired={[]}
      onOpen={vi.fn()}
      onRetry={vi.fn()}
    />
  );
}

describe('Home remote work', () => {
  const home = (props: Parameters<typeof Home>[0]) =>
    withWarnings(<Home {...props} />);
  const failed = (facts: unknown[]) => ({ retry: vi.fn(), facts });

  it('a failed remote read hides until its failure changes', () => {
    const showAgain = { name: 'Show again: Remote work could not be read' };
    const { rerender } = render(
      home({ error: failed([1000, 'Station unreachable']) }),
    );
    expect(screen.getByText('Remote work unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', hide));
    expect(screen.queryByText('Remote work unavailable')).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();

    rerender(home({ error: failed([1000, 'Station unreachable']) }));
    expect(screen.queryByText('Remote work unavailable')).toBeNull();
    rerender(home({ error: failed([1000, 'Request timed out']) }));
    expect(screen.getByText('Remote work unavailable')).toBeTruthy();
    expect(screen.queryByRole('button', showAgain)).toBeNull();
  });

  it('a refusal keeps its way to access and cannot be hidden', () => {
    render(
      home({ error: { description: 'Sign in to this Station to see it.' } }),
    );
    expect(screen.getByText('Remote work unavailable')).toBeTruthy();
    expect(screen.queryByRole('button', hide)).toBeNull();
  });

  it('unavailable environments hide until a different one is unavailable', () => {
    const showAgain = {
      name: 'Show again: Remote environments are unavailable',
    };
    const builder = { environmentId: 'env-a', environmentName: 'Builder' };
    const lab = { environmentId: 'env-b', environmentName: 'Lab' };
    const { rerender } = render(home({ unavailable: [builder] }));
    expect(screen.getByText(/Builder is unavailable right now/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', hide));
    expect(screen.queryByText(/is unavailable right now/)).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();

    // A rename is the same environment.
    rerender(
      home({ unavailable: [{ ...builder, environmentName: 'Builder 2' }] }),
    );
    expect(screen.queryByText(/is unavailable right now/)).toBeNull();
    rerender(home({ unavailable: [lab] }));
    expect(screen.getByText(/Lab is unavailable right now/)).toBeTruthy();
    expect(screen.queryByRole('button', showAgain)).toBeNull();
  });
});
