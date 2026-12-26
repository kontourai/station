/** @vitest-environment jsdom */
import { StationHttpError } from '@kontourai/station-sdk/client';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const ask = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  error: null as Error | null,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useAskToAddPluginMutation: () => ask,
}));

import { AskToAddPluginModal } from '../AskToAddPluginModal';

beforeEach(() => {
  ask.mutate.mockReset();
  ask.error = null;
});

test('a request that was not sent says so on its own line, and keeps what was typed', () => {
  const modal = () => (
    <AskToAddPluginModal onClose={vi.fn()} onSent={vi.fn()} />
  );
  const view = render(modal());
  const url = screen.getByLabelText("App's git URL");
  fireEvent.change(url, { target: { value: 'https://example.test/app.git' } });
  fireEvent.change(screen.getByLabelText("Why you'd like it"), {
    target: { value: 'For the release notes' },
  });
  const places = document.querySelectorAll('.attached-notice--line');
  expect(places).toHaveLength(1);

  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect(ask.mutate).toHaveBeenCalledOnce();
  ask.error = new StationHttpError(503, 'Unavailable');
  view.rerender(modal());
  const message = screen.getByText(/The request wasn’t sent\./);
  // The line was there before, so nothing moves when it is filled.
  expect(places[0]?.contains(message)).toBe(true);
  expect(url).toHaveProperty('value', 'https://example.test/app.git');
});
