/** @vitest-environment jsdom */

import {
  defaultNotificationPreferences,
  type NotificationPreferencesV1,
} from '@kontourai/station-contracts/notification-preferences';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  inbox: false,
  toastMode: undefined as 'all' | 'important' | 'quiet' | undefined,
  updateLocal: vi.fn(),
  preferences: {
    isLoading: false,
    error: null as (Error & { code?: string }) | null,
    data: undefined as NotificationPreferencesV1 | undefined,
    refetch: vi.fn(),
  },
  devices: [] as Array<{ id: string; name: string; revokedAt: number | null }>,
  deviceError: null as Error | null,
  retryDevices: vi.fn(),
  mutate: vi.fn(),
  patch: vi.fn(),
  patchError: null as Error | null,
  resetPatch: vi.fn(),
  resetError: null as Error | null,
}));

vi.mock('../../../hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({
    settings: { toastMode: state.toastMode },
    update: state.updateLocal,
  }),
}));
vi.mock('../../../contexts/NavigationContext', async (load) => ({
  ...(await load<typeof import('../../../contexts/NavigationContext')>()),
  useNavigationActions: () => ({ navigate: vi.fn() }),
  useNavigation: () => ({ navigate: vi.fn() }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'notification-inbox', enabled: state.inbox }],
  }),
  useNotificationPreferencesQuery: () => state.preferences,
  usePairedDevicesQuery: () => ({
    data: state.deviceError ? undefined : state.devices,
    error: state.deviceError,
    fetchStatus: 'idle',
    refetch: state.retryDevices,
  }),
  useUpdateNotificationPreferencesMutation: () => ({
    mutate: state.mutate,
    isPending: false,
    error: state.resetError,
  }),
  usePatchNotificationPreferencesMutation: () => ({
    mutate: state.patch,
    reset: state.resetPatch,
    isPending: false,
    error: state.patchError,
  }),
}));

import NotificationDeliverySettings from '../NotificationDeliverySettings';

function saved(): NotificationPreferencesV1 {
  expect(state.mutate).toHaveBeenCalledTimes(1);
  return state.mutate.mock.calls[0]![0] as NotificationPreferencesV1;
}

/** The one PATCH a change sent: only the field it changed. */
function patched(): Record<string, unknown> {
  expect(state.mutate).not.toHaveBeenCalled();
  expect(state.patch).toHaveBeenCalledTimes(1);
  return state.patch.mock.calls[0]![0] as Record<string, unknown>;
}

beforeEach(() => {
  state.inbox = false;
  state.toastMode = undefined;
  state.updateLocal.mockReset();
  state.mutate.mockReset();
  state.patchError = null;
  state.resetError = null;
  state.resetPatch.mockReset();
  state.patch.mockReset();
  state.deviceError = null;
  state.retryDevices.mockReset();
  state.preferences = {
    isLoading: false,
    error: null,
    data: defaultNotificationPreferences(),
    refetch: vi.fn(),
  };
  state.devices = [
    { id: 'phone', name: 'Pixel', revokedAt: null },
    { id: 'old', name: 'Old tablet', revokedAt: 5 },
  ];
});

/** Type a time and leave the field, which is when it counts. */
function typeTime(label: string, time: string) {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value: time } });
  fireEvent.blur(field);
}

describe('NotificationDeliverySettings', () => {
  test('a saved Off explains which alerts can still arrive without changing preferences', () => {
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      agentNotifications: 'off',
    };
    const { rerender } = render(<NotificationDeliverySettings />);
    const description = /Chats and automations can still alert you/;
    expect(
      screen.getByRole('combobox', {
        name: 'Agent notifications',
        description,
      }),
    ).toHaveProperty('value', 'off');
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      agentNotifications: 'all',
    };
    rerender(<NotificationDeliverySettings />);
    expect(screen.queryByText(description)).toBeNull();
    expect(state.patch).not.toHaveBeenCalled();
    expect(state.mutate).not.toHaveBeenCalled();
  });

  test('the shared default keeps a saved Off and the separate limits after reload', () => {
    state.inbox = true;
    state.toastMode = 'quiet';
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      agentNotifications: 'off',
      perProject: { docs: 'all' },
      perAgent: { writer: 'off' },
      perSurface: { 'device:phone': { minUrgency: 'done', hideContent: true } },
      quietHours: {
        start: '23:00',
        end: '06:00',
        timeZone: 'Europe/Berlin',
        allowAttention: false,
      },
    };
    const view = render(<NotificationDeliverySettings />);
    const group = () =>
      within(screen.getByRole('group', { name: 'Pop-ups and phone alerts' }));
    const agent = group().getByRole('combobox', {
      name: 'Agent notifications',
      description:
        /Off mutes agent alerts.*agent’s setting first, then the Project/,
    });
    expect(
      within(agent)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['All', 'Requests and failures', 'Off']);
    expect(agent).toHaveProperty('value', 'off');
    expect(
      group().getByRole('checkbox', {
        name: 'Quiet hours',
        description: /Europe\/Berlin/,
      }),
    ).toHaveProperty('checked', true);
    expect(
      group().getByRole('checkbox', { name: /Let urgent requests/ }),
    ).toHaveProperty('checked', false);
    expect(
      group().getByRole('button', { name: 'Try an alert' }),
    ).toHaveProperty('disabled', true);
    fireEvent.click(group().getByRole('button', { name: 'Device alerts (1)' }));
    const device = group().getByRole('combobox', {
      name: 'Pixel: interrupt for',
      description: /keeps mutes and quiet hours/,
    });
    expect(device).toHaveProperty('value', 'done');
    expect(within(device).getAllByRole('option')).toHaveLength(4);
    expect(
      group().getByRole('checkbox', { name: /Hide content/ }),
    ).toHaveProperty('checked', true);
    fireEvent.change(group().getByLabelText('Show alerts'), {
      target: { value: 'all' },
    });
    expect(state.updateLocal.mock.calls).toEqual([[{ toastMode: 'all' }]]);
    expect(state.patch).not.toHaveBeenCalled();
    expect(state.mutate).not.toHaveBeenCalled();
    fireEvent.change(device, { target: { value: 'info' } });
    expect(patched()).toEqual({
      perSurface: { 'device:phone': { minUrgency: 'info' } },
    });
    view.unmount();

    // A fresh read after the two field edits. Neither write touched Off.
    state.toastMode = 'all';
    state.preferences.data = {
      ...state.preferences.data,
      perSurface: { 'device:phone': { minUrgency: 'info', hideContent: true } },
    };
    render(<NotificationDeliverySettings />);
    expect(group().getByLabelText('Agent notifications')).toHaveProperty(
      'value',
      'off',
    );
    expect(group().getByLabelText('Show alerts')).toHaveProperty(
      'value',
      'all',
    );
    fireEvent.click(group().getByRole('button', { name: 'Device alerts (1)' }));
    expect(group().getByLabelText('Pixel: interrupt for')).toHaveProperty(
      'value',
      'info',
    );
    expect(
      group().getByRole('checkbox', { name: /Hide content/ }),
    ).toHaveProperty('checked', true);
    expect(state.patch).toHaveBeenCalledTimes(1);
    expect(state.updateLocal).toHaveBeenCalledTimes(1);
    expect(state.mutate).not.toHaveBeenCalled();
  });

  test('the local limit stays usable when Station settings fail, and hidden outside the preview', () => {
    state.preferences.error = new Error('Offline');
    const view = render(<NotificationDeliverySettings />);
    expect(screen.queryByLabelText('Show alerts')).toBeNull();
    state.inbox = true;
    view.rerender(<NotificationDeliverySettings />);
    const local = screen.getByLabelText('Show alerts');
    expect(local).toHaveProperty('value', 'all');
    fireEvent.change(local, { target: { value: 'important' } });
    expect(state.updateLocal.mock.calls).toEqual([
      [{ toastMode: 'important' }],
    ]);
    expect(screen.queryByLabelText('Agent notifications')).toBeNull();
    expect(state.patch).not.toHaveBeenCalled();
    expect(state.mutate).not.toHaveBeenCalled();
  });

  test('changing the agent level patches only that field', () => {
    render(<NotificationDeliverySettings />);
    fireEvent.change(screen.getByLabelText('Agent notifications'), {
      target: { value: 'attention-only' },
    });
    expect(patched()).toEqual({ agentNotifications: 'attention-only' });
  });

  test('turning quiet hours on writes a complete window; off removes it', () => {
    const { unmount } = render(<NotificationDeliverySettings />);
    fireEvent.click(screen.getByLabelText('Quiet hours'));
    expect(patched()).toEqual({
      quietHours: {
        start: '22:00',
        end: '07:00',
        allowAttention: true,
        // The server reads the window in the person's own zone.
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
    unmount();

    state.patch.mockReset();
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      quietHours: { start: '22:00', end: '07:00', allowAttention: true },
    };
    render(<NotificationDeliverySettings />);
    fireEvent.click(screen.getByLabelText('Quiet hours'));
    expect(patched()).toEqual({ quietHours: null });
  });

  test('changing urgent delivery sends only the exception', () => {
    const quietHours = {
      start: '21:30',
      end: '06:00',
      allowAttention: false,
      timeZone: 'Europe/Berlin',
    };
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      quietHours,
    };
    render(<NotificationDeliverySettings />);
    fireEvent.click(
      screen.getByRole('checkbox', { name: /Let urgent requests through/ }),
    );
    expect(patched()).toEqual({
      quietHours: { allowAttention: true },
    });
  });

  test('hiding content omits the last observed alert level', () => {
    state.devices.push({ id: 'second', name: 'Tablet', revokedAt: null });
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      perSurface: {
        'device:phone': { minUrgency: 'failed', hideContent: false },
      },
    };
    render(<NotificationDeliverySettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Device alerts (2)' }));
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Hide content on the lock screen for Pixel',
      }),
    );
    expect(patched()).toEqual({
      perSurface: {
        'device:phone': { hideContent: true },
      },
    });
  });

  test('no active devices leaves the quiet-hours editor without an empty disclosure', () => {
    state.devices = [];
    render(<NotificationDeliverySettings />);
    expect(screen.queryByRole('button', { name: /Device alerts/ })).toBeNull();
    expect(screen.getByLabelText('Quiet hours')).toBeTruthy();
  });

  test('a failed device list offers its own retry and leaves quiet hours usable', () => {
    state.deviceError = new Error('HTTP 503');
    render(<NotificationDeliverySettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.retryDevices).toHaveBeenCalledOnce();
    expect(state.preferences.refetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Quiet hours' }));
    expect(patched()).toHaveProperty('quietHours.start', '22:00');
  });

  test('changing the quiet hours end omits the old start and zone', () => {
    const quietHours = {
      start: '22:00',
      end: '07:00',
      timeZone: 'Europe/Berlin',
      allowAttention: true,
    };
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      quietHours,
    };
    render(<NotificationDeliverySettings />);
    typeTime('Quiet hours end', '08:30');
    expect(patched()).toEqual({ quietHours: { end: '08:30' } });
  });

  test('changing the quiet hours start sends no stale values', () => {
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      quietHours: { start: '22:00', end: '07:00', allowAttention: false },
    };
    render(<NotificationDeliverySettings />);
    typeTime('Quiet hours start', '21:00');
    expect(patched()).toEqual({ quietHours: { start: '21:00' } });
  });

  test('a quiet window that would be empty is not saved', () => {
    state.preferences.data = {
      ...defaultNotificationPreferences(),
      quietHours: { start: '22:00', end: '07:00', allowAttention: true },
    };
    render(<NotificationDeliverySettings />);
    typeTime('Quiet hours start', '07:00');
    expect(state.mutate).not.toHaveBeenCalled();
    expect(state.patch).not.toHaveBeenCalled();
  });

  test('per-device settings list active devices only and save under device:<id>', () => {
    render(<NotificationDeliverySettings />);
    const devices = screen.getByRole('button', { name: 'Device alerts (1)' });
    expect(screen.queryByLabelText('Pixel: interrupt for')).toBeNull();
    fireEvent.click(devices);
    expect(screen.queryByText('Old tablet')).toBeNull();
    fireEvent.change(screen.getByLabelText('Pixel: interrupt for'), {
      target: { value: 'failed' },
    });
    expect(patched()).toEqual({
      perSurface: {
        'device:phone': { minUrgency: 'failed' },
      },
    });
  });

  test('an unreadable saved document says so and offers a reset, not a form', () => {
    state.preferences = {
      isLoading: false,
      error: Object.assign(
        new Error('The saved notification preferences could not be read.'),
        { code: 'preferences_unreadable' },
      ),
      data: undefined,
      refetch: vi.fn(),
    };
    render(<NotificationDeliverySettings />);
    expect(
      screen.getByText("Couldn't load the notification delivery settings"),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Agent notifications')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(saved()).toEqual(defaultNotificationPreferences());
  });

  test('reloading after a refused edit reads the saved choices without resending them', () => {
    state.patchError = Object.assign(new Error('invalid_preferences'), {
      code: 'invalid_preferences',
      status: 400,
    });
    render(<NotificationDeliverySettings />);
    expect(screen.getByRole('alert').textContent).toContain(
      'Check the saved settings',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload settings' }));
    expect(state.resetPatch).toHaveBeenCalledOnce();
    expect(state.preferences.refetch).toHaveBeenCalledOnce();
    expect(state.patch).not.toHaveBeenCalled();
    expect(state.mutate).not.toHaveBeenCalled();
  });

  test('a failed reset is visible while the saved file remains unreadable', () => {
    state.preferences.error = Object.assign(new Error(), {
      code: 'preferences_unreadable',
    });
    state.resetError = Object.assign(new Error(), { status: 403 });
    render(<NotificationDeliverySettings />);
    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't reset notification delivery",
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'Station refused this change.',
    );
  });

  test('a transient failure offers a retry, never a reset', () => {
    const refetch = vi.fn();
    state.preferences = {
      isLoading: false,
      error: Object.assign(new Error('HTTP 503'), { code: undefined }),
      data: undefined,
      refetch,
    };
    render(<NotificationDeliverySettings />);
    expect(
      screen.queryByRole('button', { name: 'Reset to defaults' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
    expect(state.mutate).not.toHaveBeenCalled();
  });
});
