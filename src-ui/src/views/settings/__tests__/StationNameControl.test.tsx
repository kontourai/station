// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  config: { isError: false },
  update: {
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: null as unknown,
  },
  provenance: {} as Record<string, unknown>,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useConfigQuery: () => state.config,
  useConfigProvenanceQuery: () => ({ data: state.provenance }),
  useUpdateConfigMutation: () => state.update,
}));

import { describeStationFailure } from '../../../utils/stationFailure';
import { StationNameControl } from '../StationNameControl';

function renderControl(onDone?: () => void) {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={client}>
      <StationNameControl currentName="Studio Mac" onDone={onDone} />
    </QueryClientProvider>,
  );
  return { ...view, invalidate };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.config.isError = false;
  state.update.isPending = false;
  state.update.isError = false;
  state.update.error = null;
  state.provenance = {};
});

it('starts from the name every device shows, and saves only the trimmed name', () => {
  renderControl();
  const input = screen.getByLabelText('Station name') as HTMLInputElement;
  expect(input.value).toBe('Studio Mac');
  const save = screen.getByRole('button', { name: 'Save name' });
  // Unchanged is not a save.
  expect(save).toHaveProperty('disabled', true);
  fireEvent.change(input, { target: { value: '  Home Server ' } });
  expect(save).toHaveProperty('disabled', false);
  fireEvent.click(save);
  expect(state.update.mutate).toHaveBeenCalledTimes(1);
  expect(state.update.mutate.mock.calls[0]?.[0]).toEqual({
    stationName: 'Home Server',
  });
});

it('refuses a blank name before it reaches the Station', () => {
  renderControl();
  fireEvent.change(screen.getByLabelText('Station name'), {
    target: { value: '   ' },
  });
  expect(screen.getByRole('button', { name: 'Save name' })).toHaveProperty(
    'disabled',
    true,
  );
  expect(state.update.mutate).not.toHaveBeenCalled();
});

it('re-reads the Station’s status after a saved rename so every surface shows it', () => {
  const done = vi.fn();
  const { invalidate } = renderControl(done);
  fireEvent.change(screen.getByLabelText('Station name'), {
    target: { value: 'Home Server' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  const options = state.update.mutate.mock.calls[0]?.[1] as {
    onSuccess: () => void;
  };
  options.onSuccess();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['system-status'] });
  expect(done).toHaveBeenCalled();
});

it('says so when the Station refuses the rename, rather than closing as if it saved', () => {
  const refusal = new Error('refused');
  state.update.isError = true;
  state.update.error = refusal;
  const done = vi.fn();
  renderControl(done);
  // The Station gave no reason, so the line says what did not happen.
  expect(screen.getByRole('status').textContent).toBe('The name wasn’t saved.');
  expect(done).not.toHaveBeenCalled();
});

it('puts the managed badge and Get help on one line, at their own width', () => {
  state.provenance = {
    stationName: {
      source: 'managed',
      locked: true,
      organization: 'Example Corp',
      supportUrl: 'https://help.example.test/station',
    },
  };
  const { container } = renderControl();
  const badge = screen.getByText('Managed by Example Corp');
  const help = screen.getByRole('link', { name: 'Get help' });
  const row = container.querySelector('.station-name-control__managed');
  expect(row).not.toBeNull();
  // One parent for both, and that parent is not the form's column: a badge
  // that is a direct child of the column stretches to the full width.
  expect(badge.closest('.station-name-control__managed')).toBe(row);
  expect(help.closest('.station-name-control__managed')).toBe(row);
  expect(badge.parentElement).toBe(row);
  expect(help.parentElement).toBe(row);
});

it('leaves the managed row empty when no policy manages the name', () => {
  const { container } = renderControl();
  const row = container.querySelector('.station-name-control__managed');
  // Present, but with nothing in it: the stylesheet hides an empty row.
  expect(row).not.toBeNull();
  expect(row?.childElementCount).toBe(0);
  expect(row?.textContent).toBe('');
});

it('is disabled, with the policy’s badge, when a managed policy locks the name', () => {
  state.provenance = {
    stationName: {
      source: 'managed',
      locked: true,
      organization: 'Acme',
      supportUrl: null,
    },
  };
  renderControl();
  expect(screen.getByLabelText('Station name')).toHaveProperty(
    'disabled',
    true,
  );
});

it('C5: under a lock says whose policy set the name, and offers no Save name', () => {
  state.provenance = {
    stationName: {
      source: 'managed',
      locked: true,
      organization: 'Example Corp',
      supportUrl: 'https://help.example.test/station',
    },
  };
  renderControl();
  expect(screen.getByText('Set by Example Corp’s policy.')).toBeTruthy();
  expect(
    screen.queryByText(/Only this Station’s local operator can change it/),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save name' })).toBeNull();
  expect(screen.getByLabelText('Station name')).toHaveProperty(
    'disabled',
    true,
  );
});

it('C5: a managed default that is not locked keeps the editor and its own hint', () => {
  state.provenance = {
    stationName: {
      source: 'managed',
      locked: false,
      organization: 'Example Corp',
      supportUrl: null,
    },
  };
  renderControl();
  expect(screen.getByRole('button', { name: 'Save name' })).toBeTruthy();
  expect(screen.queryByText(/^Set by /)).toBeNull();
});

it('C5: Cancel stays available under a lock, so the editor can be closed', () => {
  state.provenance = {
    stationName: {
      source: 'managed',
      locked: true,
      organization: 'Example Corp',
      supportUrl: null,
    },
  };
  const done = vi.fn();
  renderControl(done);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(done).toHaveBeenCalled();
});
