/** @vitest-environment jsdom */
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../contexts/NavigationContext';
import { AddToolServerDialog } from '../views/integrations/AddToolServerDialog';

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});
const accountSentinel = 'fixture-local-environment-value';
const server = {
  id: 'reports',
  displayName: 'Reports',
  kind: 'mcp',
  transport: 'stdio',
  instanceId: '18837c71-f868-46c5-93fb-fae1d207957d',
  executionReview: 'e'.repeat(64),
  enabled: false,
};

function mount(failSecure = false) {
  const calls: Array<{ path: string; body: unknown }> = [];
  _setApiBase('http://station.test');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push({
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      switch (path) {
        case '/integrations/reviewed':
        case '/integrations/reports/environment':
        case '/integrations/reports/reconnect':
          if (failSecure && path.endsWith('/environment'))
            return Response.json(
              { success: false, error: 'Fixture write refused.' },
              { status: 409 },
            );
          return Response.json({ success: true, data: server });
        default:
          throw new Error(`Unexpected fixture request: ${path}`);
      }
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  render(
    <NavigationProvider>
      <QueryClientProvider client={client}>
        <AddToolServerDialog
          initialTab="own"
          onClose={vi.fn()}
          onOpen={vi.fn()}
        />
      </QueryClientProvider>
    </NavigationProvider>,
  );
  return { calls, client };
}

function pasteConfig(text: string) {
  fireEvent.paste(screen.getByRole('textbox', { name: 'MCP configuration' }), {
    clipboardData: { getData: () => text },
  });
}

test('asks which pasted server to add and runs the local check only after explicit consent', async () => {
  const { calls } = mount();
  pasteConfig(
    JSON.stringify({
      mcpServers: {
        reports: { command: 'fixture-tool', env: { TOKEN: accountSentinel } },
        calendar: { command: 'fixture-calendar' },
      },
    }),
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Which one?' }), {
    target: { value: 'reports' },
  });
  const raw = screen.getByRole<HTMLInputElement>('textbox', {
    name: 'MCP configuration',
  });
  expect(raw.value).toContain('${TOKEN}');
  expect(raw.value).not.toContain(accountSentinel);
  expect(
    screen.getByLabelText<HTMLInputElement>('TOKEN secret value').value,
  ).toBe(accountSentinel);
  expect(screen.getByText(/This program runs on this computer/)).toBeTruthy();
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Add and run a check' }));
  await waitFor(() =>
    expect(calls.map(({ path }) => path)).toEqual([
      '/integrations/reviewed',
      '/integrations/reports/environment',
      '/integrations/reports/reconnect',
    ]),
  );
  expect(JSON.stringify(calls[0].body)).not.toContain(accountSentinel);
  expect(JSON.stringify(calls[1].body)).toContain(accountSentinel);
  expect(JSON.stringify(calls[2].body)).not.toContain(accountSentinel);
  expect(await screen.findByText('Off')).toBeTruthy();
});

test('clears rejected paste and evicts secure values after a failed write without checking', async () => {
  const { calls, client } = mount(true);
  pasteConfig(
    `{"mcpServers":{"reports":{"command":"fixture-tool","env":{"TOKEN":"${accountSentinel}"}}},`,
  );
  expect(
    screen.getByRole<HTMLInputElement>('textbox', { name: 'MCP configuration' })
      .value,
  ).toBe('');
  expect(screen.queryByText(accountSentinel)).toBeNull();
  pasteConfig(
    JSON.stringify({
      mcpServers: {
        reports: { command: 'fixture-tool', env: { TOKEN: accountSentinel } },
      },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add and run a check' }));
  expect(
    await screen.findByText(/Could not finish adding and checking/),
  ).toBeTruthy();
  expect(calls.map(({ path }) => path)).toEqual([
    '/integrations/reviewed',
    '/integrations/reports/environment',
  ]);
  expect(
    JSON.stringify(
      client
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables),
    ),
  ).not.toContain(accountSentinel);
  expect(screen.queryByLabelText('TOKEN secret value')).toBeNull();
});
