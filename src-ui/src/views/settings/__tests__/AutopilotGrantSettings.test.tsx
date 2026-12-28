// @vitest-environment jsdom

import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  AutopilotPostureControl,
  DraftAutopilotSection,
} from '../../../components/conversation/AutopilotPostureControl';
import { AutopilotGrantSettings } from '../AutopilotGrantSettings';

let previewEnabled = true;
let apiBase = 'http://station.test';

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'autopilot-mode', enabled: previewEnabled }],
  }),
}));

vi.mock('@kontourai/station-sdk/client', () => ({
  getJson: vi.fn(),
  authenticatedFetch: vi.fn(),
}));

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase,
    authorityKey: 'operator',
  }),
}));

beforeEach(() => {
  previewEnabled = true;
  apiBase = 'http://station.test';
  vi.clearAllMocks();
});

test('draft Autopilot shows Off only when available and no duration is selected', () => {
  const selection = { onPick: vi.fn() };
  const { rerender } = render(
    <DraftAutopilotSection selection={selection} blocked={false} />,
  );
  expect(screen.getByText('Autopilot · Off')).toBeTruthy();

  rerender(
    <DraftAutopilotSection
      selection={{ ...selection, seconds: 3600 }}
      blocked={false}
    />,
  );
  expect(screen.getByText('Autopilot')).toBeTruthy();
  expect(
    screen.getByRole('button', { name: '1 hour', pressed: true }),
  ).toBeTruthy();

  rerender(<DraftAutopilotSection selection={selection} blocked />);
  expect(screen.getByText('Autopilot')).toBeTruthy();
  expect(screen.getByText('Managed by your organization.')).toBeTruthy();
  expect(
    screen.queryByRole('group', { name: 'Autopilot duration' }),
  ).toBeNull();
});

test('renders active autopilot grants in Settings and chat posture control with stop action', async () => {
  const expiresAt = Date.now() + 3_600_000;
  vi.mocked(getJson).mockImplementation(async (url) => {
    if (String(url).endsWith('/sessions/child-1')) {
      return Response.json({
        success: true,
        managedBlocked: false,
        data: {
          active: true,
          grantId: 'grant-1',
          scope: { kind: 'conversation-tree', rootConversationId: 'conv-root' },
          createdAt: Date.now(),
          expiresAt,
        },
      });
    }
    return Response.json({
      success: true,
      managedBlocked: false,
      ignoredEntries: 0,
      data: [
        {
          id: 'grant-1',
          scope: { kind: 'conversation-tree', rootConversationId: 'conv-root' },
          expiry: { kind: 'duration', seconds: 3600 },
          createdAt: Date.now(),
          expiresAt,
          createdBy: 'operator',
          ownerPrincipalId: 'local-operator',
        },
      ],
    });
  });
  vi.mocked(authenticatedFetch).mockResolvedValue(
    Response.json({ success: true, data: { revoked: true } }),
  );

  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <AutopilotGrantSettings />
      <AutopilotPostureControl
        apiBase="http://station.test"
        sessionId="child-1"
        conversationId="conv-root"
      />
    </QueryClientProvider>,
  );

  expect(await screen.findByText(/Chat tree · conv-root/)).toBeTruthy();
  // The composer shows a compact chip, not a strip and a Stop button.
  const chip = await screen.findByRole('button', {
    name: /^Autopilot on, (60m|1h) left$/,
  });
  expect(screen.queryByRole('menuitem', { name: 'Stop autopilot' })).toBeNull();

  fireEvent.click(chip);
  expect(chip.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('This chat & spawned work')).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Stop autopilot' }));
  await waitFor(() => {
    expect(authenticatedFetch).toHaveBeenCalledWith(
      'http://station.test/config/autopilot-grants/grant-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});

test('the reply Autopilot menu offers bounded chat-tree grants and respects a managed block', async () => {
  vi.mocked(getJson).mockResolvedValueOnce(
    Response.json({
      success: true,
      managedBlocked: false,
      data: { active: false },
    }),
  );
  vi.mocked(authenticatedFetch).mockResolvedValue(
    Response.json({ success: true, data: { id: 'grant-2' } }, { status: 201 }),
  );

  const queryClient = new QueryClient();
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <AutopilotPostureControl
        apiBase="http://station.test"
        sessionId="session-1"
        conversationId="conv-1"
      />
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Autopilot off' }));
  expect(authenticatedFetch).not.toHaveBeenCalled();
  expect(
    screen.getByText(/Full access for a while, then back to your mode/),
  ).toBeTruthy();
  expect(screen.getByText(/This chat and the work it starts/)).toBeTruthy();
  expect(
    screen
      .getAllByRole('menuitem')
      .map((item) => item.getAttribute('aria-label')),
  ).toEqual([
    'Turn on autopilot for 1 hour',
    'Turn on autopilot for 4 hours',
    'Turn on autopilot for 6 hours',
    'Turn on autopilot for 24 hours',
  ]);

  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Turn on autopilot for 24 hours' }),
  );
  await waitFor(() => {
    expect(authenticatedFetch).toHaveBeenCalledWith(
      'http://station.test/config/autopilot-grants',
      expect.objectContaining({ method: 'POST' }),
    );
  });
  const [, init] = vi.mocked(authenticatedFetch).mock.calls[0]!;
  expect(JSON.parse(String(init?.body))).toEqual({
    scope: { kind: 'conversation-tree', rootConversationId: 'conv-1' },
    expiry: { kind: 'duration', seconds: 86_400 },
  });

  unmount();

  vi.mocked(getJson).mockReset();
  vi.mocked(getJson).mockResolvedValueOnce(
    Response.json({
      success: true,
      managedBlocked: true,
      data: { active: false },
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AutopilotPostureControl
        apiBase="http://station.test"
        sessionId="session-2"
        conversationId="conv-2"
      />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(getJson).toHaveBeenCalledTimes(1);
  });
  expect(screen.queryByRole('button', { name: /^Autopilot/ })).toBeNull();
});

test('switching Stations closes a grant menu even when the session ID matches', async () => {
  const read = vi.mocked(getJson).mockReset();
  read
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: {
          active: true,
          grantId: 'only-here',
          scope: { kind: 'user' },
          expiresAt: null,
        },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ success: true, data: { active: false } }),
    );
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const chat = () => (
    <QueryClientProvider client={client}>
      <AutopilotPostureControl apiBase={apiBase} sessionId="same" />
    </QueryClientProvider>
  );
  const view = render(chat());
  fireEvent.click(
    await screen.findByRole('button', { name: /Autopilot on, until restart/ }),
  );
  expect(screen.getByRole('menuitem', { name: 'Stop autopilot' })).toBeTruthy();
  apiBase = 'http://other.test';
  view.rerender(chat());
  expect(screen.queryByRole('menuitem', { name: 'Stop autopilot' })).toBeNull();
  const chip = await screen.findByRole('button', { name: 'Autopilot off' });
  expect(chip.getAttribute('aria-expanded')).toBe('false');
  expect(read).toHaveBeenLastCalledWith(
    'http://other.test/config/autopilot-grants/sessions/same',
    expect.objectContaining({
      requestScope: expect.objectContaining({ apiBase }),
    }),
  );
  expect(authenticatedFetch).not.toHaveBeenCalled();
  view.unmount();
  client.clear();
});

test('Settings still offers revocation after the Autopilot preview is turned off', async () => {
  previewEnabled = false;
  const read = vi.mocked(getJson).mockReset();
  read
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: [{ id: 'existing', scope: { kind: 'user' }, expiresAt: null }],
      }),
    )
    .mockResolvedValueOnce(Response.json({ success: true, data: [] }));
  vi.mocked(authenticatedFetch).mockResolvedValueOnce(
    Response.json({ success: true }),
  );
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <AutopilotGrantSettings />
      <AutopilotPostureControl apiBase={apiBase} sessionId="same" />
    </QueryClientProvider>,
  );
  const stop = await screen.findByRole('button', { name: 'Stop' });
  expect(
    screen.queryByRole('button', { name: /Autopilot on|Autopilot off/ }),
  ).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.click(stop);
  await waitFor(() =>
    expect(authenticatedFetch).toHaveBeenCalledWith(
      'http://station.test/config/autopilot-grants/existing',
      expect.objectContaining({ method: 'DELETE' }),
    ),
  );
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull(),
  );
  view.unmount();
  client.clear();
});

test('the all-chat confirmation describes the remaining limits before the operator grants access', async () => {
  vi.mocked(getJson).mockResolvedValueOnce(
    Response.json({ success: true, data: [] }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AutopilotGrantSettings />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Start autopilot for all chats',
    }),
  );
  expect(
    screen.getByRole('button', {
      name: 'Confirm autopilot for all chats',
      description:
        'Autopilot approves routine requests across your chats. Workspace and policy limits still apply.',
    }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(authenticatedFetch).not.toHaveBeenCalled();
});

test('a permission that ended with its device says so and can be removed', async () => {
  vi.mocked(getJson).mockImplementation(async () =>
    Response.json({
      success: true,
      data: [
        {
          id: 'ended',
          scope: { kind: 'user' },
          expiresAt: null,
          madeByDevice: { deviceId: 'phone' },
          endedWithMaker: true,
        },
      ],
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AutopilotGrantSettings />
    </QueryClientProvider>,
  );
  expect(
    await screen.findByText(
      'The device that turned it on may no longer skip approvals.',
    ),
  ).toBeTruthy();
  expect(screen.getByText('Ended')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
});
