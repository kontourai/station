// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentModelPicker } from '../components/agent-model/AgentModelPicker';
import {
  HomeRecentWorkSection,
  type HomeRemoteReadError,
  type HomeRemoteReadState,
} from '../components/home/HomeRecentWorkSection';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { SessionModelPicker } from '../components/session/SessionModelPicker';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import type { AgentModelEntry } from '../hooks/useAgentModelCatalog';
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
  useApiBase: () => ({ apiBase: 'http://station.test' }),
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

describe('the shared Agent & model picker', () => {
  const entry = (...ids: string[]): AgentModelEntry => ({
    slug: 'codex',
    name: 'Codex',
    models: ids.map((id) => ({
      id,
      name: id.toUpperCase(),
      providerId: 'openai',
    })),
  });
  const anchor = { current: document.createElement('button') };
  const picker = (stale: boolean, entries = [entry('gpt-5.6')]) =>
    withWarnings(
      <AgentModelPicker
        entries={entries}
        agentSlug="codex"
        anchorRef={anchor}
        stale={stale}
        onClose={vi.fn()}
        onSelect={vi.fn()}
        onRuntimeOptionChange={vi.fn()}
      />,
    );
  const notice = () => screen.queryByText('Model data could not be refreshed');
  const showAgain = { name: 'Show again: Models could not be refreshed' };

  it('hides until the retained models change, and lists in Settings', () => {
    const { rerender } = render(picker(true));
    expect(notice()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', hide));
    expect(notice()).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();

    rerender(picker(true));
    expect(notice()).toBeNull();

    rerender(picker(true, [entry('gpt-5.6', 'gpt-5.7')]));
    expect(notice()).toBeTruthy();
    expect(screen.queryByRole('button', showAgain)).toBeNull();
  });

  it('a confirmed refresh forgets the choice, and Show again brings it back', () => {
    const { rerender } = render(picker(true));
    fireEvent.click(screen.getByRole('button', hide));
    fireEvent.click(screen.getByRole('button', showAgain));
    expect(notice()).toBeTruthy();

    fireEvent.click(screen.getByRole('button', hide));
    rerender(picker(false));
    expect(screen.queryByRole('button', showAgain)).toBeNull();
    rerender(picker(true));
    expect(notice()).toBeTruthy();
  });
});

function Home({
  error,
  unavailable = [],
  read = { answered: unavailable.length > 0, succeeded: !error },
}: {
  error?: HomeRemoteReadError;
  unavailable?: { environmentId: string; environmentName: string }[];
  read?: HomeRemoteReadState;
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
      remoteRead={read}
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

  it('a refetch that resets the read to pending keeps the choice; only a success forgets it', () => {
    const showAgain = { name: 'Show again: Remote work could not be read' };
    const pending = { answered: false, succeeded: false };
    const outage = () => home({ error: failed([0, 'Station unreachable']) });
    const { rerender } = render(outage());
    fireEvent.click(screen.getByRole('button', hide));

    // react-query clears the error of a read with no answer while it refetches.
    rerender(home({ read: pending }));
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
    rerender(outage());
    expect(screen.queryByText('Remote work unavailable')).toBeNull();

    rerender(home({ read: { answered: true, succeeded: true } }));
    expect(screen.queryByRole('button', showAgain)).toBeNull();
    rerender(outage());
    expect(screen.getByText('Remote work unavailable')).toBeTruthy();
  });

  it('unavailable environments stay hidden while no answer is held', () => {
    const builder = { environmentId: 'env-a', environmentName: 'Builder' };
    const { rerender } = render(home({ unavailable: [builder] }));
    fireEvent.click(screen.getByRole('button', hide));
    rerender(home({ read: { answered: false, succeeded: false } }));
    rerender(home({ unavailable: [builder] }));
    expect(screen.queryByText(/is unavailable right now/)).toBeNull();
  });

  it('a refusal keeps its way to access and cannot be hidden', () => {
    render(home({ error: { refused: 'signed-out' } }));
    expect(screen.getByText('Remote work unavailable')).toBeTruthy();
    expect(
      screen.getByText('Sign in to this Station to see remote work.'),
    ).toBeTruthy();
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
