// @vitest-environment jsdom

import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import {
  AutopilotGrantSettings,
  AutopilotPostureControl,
} from '../AutopilotGrantSettings';

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'autopilot-mode', enabled: true }],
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

test('renders active autopilot grants in Settings and chat posture control with stop action', async () => {
  const expiresAt = Date.now() + 3_600_000;
  vi.mocked(getJson).mockImplementation(async (url) => {
    if (String(url).endsWith('/sessions/child-1')) {
      return Response.json({
        success: true,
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
  expect(
    await screen.findByText(/Autopilot · This chat & spawned work/),
  ).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Stop autopilot' }));
  await waitFor(() => {
    expect(authenticatedFetch).toHaveBeenCalledWith(
      'http://station.test/config/autopilot-grants/grant-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
