// @vitest-environment jsdom

import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { DelegationGrantPostureBadge } from '../../../components/conversation/DelegationGrantPostureBadge';
import { DelegationGrantSettings } from '../DelegationGrantSettings';

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'delegation-grants', enabled: true }],
  }),
}));

vi.mock('@kontourai/station-sdk/client', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk/client')>()),
  getJson: vi.fn(),
  authenticatedFetch: vi.fn(),
}));

const host = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'operator',
}));

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => host,
}));

const endpoint = `${host.apiBase}/config/delegation-grants`;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getJson).mockImplementation(async () =>
    Response.json({ success: true, data: [] }),
  );
});

async function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DelegationGrantSettings />
    </QueryClientProvider>,
  );
  const summary = await screen.findByText('Add a grant', {
    selector: 'summary',
  });
  expect(summary.closest('details')?.open).toBe(false);
  return summary;
}

/** With no grant, one quiet line stands in; its Add a grant opens the form. */
async function openForm() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DelegationGrantSettings />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Add a grant' }));
  const summary = await screen.findByText('Add a grant', {
    selector: 'summary',
  });
  await waitFor(() => expect(summary.closest('details')?.open).toBe(true));
  return screen.getByRole('button', { name: 'Add grant' });
}

function fill(name: RegExp, value: string) {
  const field = screen.getByRole('textbox', { name });
  fireEvent.change(field, { target: { value } });
  return field as HTMLInputElement;
}

test('requires a target in each list and focuses invalid paths without contacting Station', async () => {
  const add = await openForm();
  fireEvent.click(add);
  for (const name of [/Agents/, /Models/, /Projects/]) {
    const input = fill(name, ' , , ');
    expect(input.validity.patternMismatch).toBe(true);
    fireEvent.click(add);
    fill(name, 'one, two');
  }
  for (const invalid of ['{', 'null', '[]', '{"two":"hooks"}']) {
    const editor = fill(/Extra Git paths/, invalid);
    fireEvent.click(add);
    expect(document.activeElement).toBe(editor);
    expect(editor.getAttribute('aria-invalid')).toBe('true');
    expect(
      document.getElementById(editor.getAttribute('aria-describedby')!)
        ?.textContent,
    ).toContain('Enter a JSON object');
  }
  expect(authenticatedFetch).not.toHaveBeenCalled();
});

test('keeps refused input, prevents duplicate saves, and clears consent after a confirmed grant', async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => (finish = resolve));
  vi.mocked(authenticatedFetch)
    .mockResolvedValueOnce(
      Response.json(
        {
          success: false,
          error: 'High-risk Git writes require separate operator confirmation.',
        },
        { status: 400 },
      ),
    )
    .mockReturnValueOnce(pending);
  const add = await openForm();
  const agents = fill(/Agents/, ' writer, reviewer ');
  fill(/Models/, 'local');
  fill(/Projects/, 'demo');
  const paths = fill(/Extra Git paths/, '{"demo":["hooks"]}');
  fireEvent.click(add);
  await screen.findByText(
    'Remove the high-risk Git paths or confirm shared Git writes.',
  );
  expect(agents.value).toBe(' writer, reviewer ');
  const summary = screen.getByText('Add a grant', { selector: 'summary' });
  expect(summary.closest('details')?.open).toBe(true);
  fireEvent.click(summary);
  fireEvent.click(summary);
  expect(paths.value).toBe('{"demo":["hooks"]}');
  const consent = screen.getByRole('checkbox', {
    name: /I confirm/,
  }) as HTMLInputElement;
  fireEvent.click(consent);
  fireEvent.click(add);
  await waitFor(() => expect(add.matches(':disabled')).toBe(true));
  fireEvent.click(add);
  expect(authenticatedFetch).toHaveBeenCalledTimes(2);
  const [url, request] = vi.mocked(authenticatedFetch).mock.calls[1]!;
  expect(url).toBe(endpoint);
  expect(request).toMatchObject({
    method: 'POST',
    requestScope: { authorityKey: 'operator' },
  });
  expect(JSON.parse(String(request?.body))).toMatchObject({
    agents: ['writer', 'reviewer'],
    models: ['local'],
    projects: ['demo'],
    scope: { kind: 'project' },
    ownWorktree: true,
    extraGitWritePaths: { demo: ['hooks'] },
    highRiskGitWritesConfirmed: true,
  });
  finish(
    Response.json({ success: true, data: { id: 'saved' } }, { status: 201 }),
  );
  await waitFor(() => expect(agents.value).toBe(''));
  expect(summary.closest('details')?.open).toBe(false);
  expect(document.activeElement).toBe(summary);
  expect(consent.checked).toBe(false);
  expect(paths.value).toBe('');
});

test('submits each choice under its own name and starts the next grant from the defaults', async () => {
  vi.mocked(authenticatedFetch).mockResolvedValue(
    Response.json({ success: true, data: { id: 'saved' } }, { status: 201 }),
  );
  const add = await openForm();
  const choices = {
    Access: ['Confined coding', 'Full access'],
    Scope: ['Project', 'Parent conversation'],
    Network: ['Engine default', 'Allowlist'],
    Expiry: ['Parent session ends', 'After a duration'],
  };
  for (const [label, [initial, chosen]] of Object.entries(choices)) {
    fireEvent.click(
      screen.getByRole('button', { name: `${label}, ${initial}` }),
    );
    fireEvent.click(screen.getByRole('menuitemradio', { name: chosen }));
  }
  for (const name of [/Agents/, /Models/, /Projects/]) fill(name, 'one');
  fill(/Parent conversation ID/, 'conversation-1');
  fill(/Allowed hosts/, 'example.test');
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '30' } });
  fireEvent.click(add);
  await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledTimes(1));
  const [, request] = vi.mocked(authenticatedFetch).mock.calls[0]!;
  expect(JSON.parse(String(request?.body))).toMatchObject({
    access: 'full-access',
    scope: { kind: 'conversation', conversationId: 'conversation-1' },
    network: { mode: 'allowlist', allowedHosts: ['example.test'] },
    expiry: { kind: 'duration', seconds: 1800 },
  });
  for (const [label, [initial]] of Object.entries(choices))
    await screen.findByLabelText(`${label}, ${initial}`);
});

test('revokes the selected grant and rereads the scoped list', async () => {
  vi.mocked(getJson).mockResolvedValueOnce(
    Response.json({
      success: true,
      data: [
        {
          id: 'grant-1',
          scope: { kind: 'project' },
          access: 'confined',
          agents: ['writer'],
          models: ['local'],
          projects: ['demo'],
          network: { mode: 'default' },
          expiry: { kind: 'revoked' },
          extraGitWritePaths: {},
          createdBy: 'operator',
          createdAt: 1,
          children: [],
          ownWorktree: true,
        },
      ],
    }),
  );
  vi.mocked(authenticatedFetch).mockResolvedValueOnce(
    Response.json({ success: true, data: { revoked: true } }),
  );
  const summary = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  expect(summary.closest('details')?.open).toBe(false);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull(),
  );
  expect(authenticatedFetch).toHaveBeenCalledWith(
    `${endpoint}/grant-1`,
    expect.objectContaining({
      method: 'DELETE',
      requestScope: expect.objectContaining({ authorityKey: 'operator' }),
    }),
  );
  expect(getJson).toHaveBeenCalledTimes(2);
});

test('reports confirmed risky writes in Settings and on the granted child', async () => {
  vi.mocked(getJson).mockImplementation(async (url) => {
    if (String(url).endsWith('/sessions/child')) {
      return Response.json({
        success: true,
        data: {
          access: 'confined',
          scope: 'project',
          ownWorktree: true,
          network: 'open',
          highRiskGitWrites: true,
        },
      });
    }
    return Response.json({
      success: true,
      ignoredEntries: 1,
      data: [
        {
          id: 'grant',
          access: 'confined',
          scope: { kind: 'project' },
          agents: ['codex'],
          models: ['coding'],
          projects: ['project'],
          ownWorktree: true,
          network: { mode: 'default' },
          expiry: { kind: 'revoked' },
          createdBy: 'operator',
          createdAt: 0,
          extraGitWritePaths: { project: ['hooks'] },
          children: ['child'],
          highRiskGitWrites: true,
        },
      ],
    });
  });
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <DelegationGrantSettings />
      <DelegationGrantPostureBadge
        apiBase="http://station.test"
        sessionId="child"
      />
    </QueryClientProvider>,
  );

  expect(await screen.findByText('High-risk Git writes')).toBeTruthy();
  expect(
    await screen.findByText(/Confined worktree.*High-risk Git writes/),
  ).toBeTruthy();
  expect(
    screen.getByText("Open (Codex can't enforce an allowlist)"),
  ).toBeTruthy();
  expect(
    screen.getByText(/Station ignored unsigned or invalid grants/),
  ).toBeTruthy();
});

test('a child with the same ID on a different Station has its own grant', async () => {
  const read = vi.mocked(getJson).mockReset();
  read
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: { access: 'full-access', scope: 'station' },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: { access: 'expired' },
      }),
    );
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const badge = (apiBase: string) => (
    <QueryClientProvider client={client}>
      <DelegationGrantPostureBadge apiBase={apiBase} sessionId="same/child" />
    </QueryClientProvider>
  );
  const other = 'http://other.test';
  const view = render(badge(other));
  expect(read).not.toHaveBeenCalled();
  view.rerender(badge(host.apiBase));
  expect(await screen.findByText(/Full access · Open network/)).toBeTruthy();
  const initial = host.apiBase;
  try {
    host.apiBase = other;
    view.rerender(badge(other));
    expect(screen.queryByText(/Full access · Open network/)).toBeNull();
    expect(await screen.findByText('Delegation grant ended')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(
      `${other}/config/delegation-grants/sessions/same%2Fchild`,
      expect.objectContaining({ requestScope: host }),
    );
  } finally {
    host.apiBase = initial;
    view.unmount();
    client.clear();
  }
});
