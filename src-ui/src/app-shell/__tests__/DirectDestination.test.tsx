/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test', connectionId: 'coast' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../useShellRecovery', () => ({
  useShellRecovery: () => ({ data: { kind: 'unsupported' }, isPending: false }),
}));
vi.mock('../../components/StationConnectingScreen', () => ({
  StationConnectingScreen: () => <p>Opening</p>,
}));
vi.mock('../../views/SafeModeView', () => ({
  SafeModeView: ({ failedSlot }: { failedSlot?: string | null }) => (
    <p>Recovery for {failedSlot}</p>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(path: string, broken?: 'home' | 'chat' | 'project') {
  vi.resetModules();
  vi.stubGlobal('location', { ...window.location, pathname: path });
  const requests: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.doMock('../../views/HomeView', async () => {
    requests.push('home');
    await held;
    if (broken === 'home') throw new Error('Home unavailable');
    return { HomeView: () => null, isBuiltinHomeSelected: () => true };
  });
  vi.doMock('../../components/chat-dock/ChatDock', async () => {
    requests.push('dock');
    await held;
    if (broken === 'chat') throw new Error('Chat unavailable');
    return { ChatWorkspacePane: () => null };
  });
  vi.doMock('../../views/ProjectPage', () => {
    requests.push('project');
    if (broken === 'project') throw new Error('Project unavailable');
    return { ProjectPage: () => null };
  });
  vi.doMock('../ChatsRoute', () => {
    requests.push('chat');
    return { default: () => null };
  });
  vi.doMock('../../views/SettingsView', () => {
    requests.push('settings');
    return { SettingsView: () => null };
  });
  const { QueryClient, QueryClientProvider } = await import(
    '@tanstack/react-query'
  );
  const { ShellBootBoundary } = await import('../ShellBootBoundary');
  const { shellAdmitsPluginBundles } = await import('../shellBootAdmission');
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ShellBootBoundary pluginBootstrap={<p>Plugins</p>}>
        <input aria-label="Draft" />
      </ShellBootBoundary>
    </QueryClientProvider>,
  );
  return { requests, release, shellAdmitsPluginBundles };
}

test.each([
  ['/projects/coast', 'project'],
  ['/chats/crossings', 'chat'],
  ['/settings', 'settings'],
  ['/', undefined],
] as const)(
  'starts only the requested page during required checks on %s',
  async (path, page) => {
    const { requests, release, shellAdmitsPluginBundles } = await open(path);
    try {
      const expected = page ? [page, 'home', 'dock'] : ['home', 'dock'];
      await waitFor(() =>
        expect([...requests].sort()).toEqual(expected.sort()),
      );
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(shellAdmitsPluginBundles()).toBe(false);
      expect(screen.queryByText('Plugins')).toBeNull();
    } finally {
      release();
    }
    await screen.findByText('Plugins');
    expect(shellAdmitsPluginBundles()).toBe(true);
  },
);

test('explicit Safe mode opens without any page or required modules', async () => {
  const { requests, release, shellAdmitsPluginBundles } =
    await open('/safe-mode');
  try {
    await screen.findByText(/Recovery for/);
    expect(requests).toEqual([]);
    expect(shellAdmitsPluginBundles()).toBe(false);
  } finally {
    release();
  }
});

test.each(['home', 'chat'] as const)(
  'a broken %s still opens Safe mode on a direct link',
  async (slot) => {
    const { requests, release, shellAdmitsPluginBundles } = await open(
      '/projects/coast',
      slot,
    );
    try {
      await waitFor(() => expect(requests).toContain('project'));
      expect(screen.queryByRole('textbox')).toBeNull();
    } finally {
      release();
    }
    await screen.findByText(`Recovery for ${slot}`);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(shellAdmitsPluginBundles()).toBe(false);
  },
);

test('a missing destination does not count as a broken required module', async () => {
  const { requests, release, shellAdmitsPluginBundles } = await open(
    '/projects/coast',
    'project',
  );
  try {
    await waitFor(() => expect(requests).toContain('project'));
  } finally {
    release();
  }
  await screen.findByText('Plugins');
  expect(shellAdmitsPluginBundles()).toBe(true);
  expect(screen.queryByText(/Recovery for/)).toBeNull();
});
