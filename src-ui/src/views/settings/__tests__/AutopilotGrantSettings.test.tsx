// @vitest-environment jsdom

import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { AutopilotGrantSettings } from '../AutopilotGrantSettings';
import {
  AutopilotPostureControl,
  DraftAutopilotSection,
} from '../AutopilotPostureControl';

let previewEnabled = true;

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
    apiBase: 'http://station.test',
    authorityKey: 'operator',
  }),
}));

beforeEach(() => {
  previewEnabled = true;
  vi.clearAllMocks();
});

test('the draft shows Autopilot as off only when available with no duration selected', () => {
  const onPick = vi.fn();
  const { rerender } = render(
    <DraftAutopilotSection blocked={false} selection={{ onPick }} />,
  );
  expect(screen.getByText('Autopilot · Off')).toBeTruthy();

  rerender(
    <DraftAutopilotSection
      blocked={false}
      selection={{ seconds: 3600, onPick }}
    />,
  );
  expect(screen.queryByText('Autopilot · Off')).toBeNull();
  expect(
    screen.getByRole('button', { name: '1 hour', pressed: true }),
  ).toBeTruthy();

  rerender(<DraftAutopilotSection blocked selection={{ onPick }} />);
  expect(screen.queryByText('Autopilot · Off')).toBeNull();
  expect(screen.getByText('Managed by your organization.')).toBeTruthy();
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
