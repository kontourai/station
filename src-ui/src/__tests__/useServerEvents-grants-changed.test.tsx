/**
 * @vitest-environment jsdom
 */

import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { beforeEach, expect, test, vi } from 'vitest';

/**
 * archive#3815  `PluginRegistry` copies `permissions.granted`
 * into each loaded layout record, and `PluginFrameHost` authorizes frame
 * navigation and its authenticated API bridge against THAT snapshot. So
 * invalidating the `plugins` query alone left an already-open frame bridging
 * with a permission the panel had just reported as removed, until some
 * unrelated reload happened to refresh the registry.
 *
 * The registry reload is the part with no user-visible symptom until it
 * matters, which is exactly why it needs a test rather than a careful
 * reading.
 */

const reload = vi.hoisted(() => vi.fn());
const reconcile = vi.hoisted(() => vi.fn(async () => 'unchanged'));
const registry = vi.hoisted(() => ({
  readAgainQuietly: vi.fn(),
  turnOff: undefined as unknown,
}));
vi.mock('../core/PluginRegistry', () => ({
  pluginRegistry: Object.assign(registry, { reload, turnOff: { reconcile } }),
}));

import { invalidateQueriesForServerEvent } from '../hooks/useServerEvents';
import { invalidateQueriesForMissedServerEvents } from '../hooks/useServerEventsListener';

beforeEach(() => {
  reload.mockClear();
});

async function dispatch(event: string) {
  const invalidateQueries = vi.fn();
  invalidateQueriesForServerEvent(event, { invalidateQueries });
  // The reload is loaded lazily through a dynamic import.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return invalidateQueries;
}

test('a grants change refreshes the plugin list AND the loaded registry', async () => {
  const invalidateQueries = await dispatch(
    SERVER_EVENTS.PLUGINS_GRANTS_CHANGED,
  );

  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['plugins'] });
  // Without this, a frame that is already open keeps using a withdrawn
  // permission.
  expect(reload).toHaveBeenCalledTimes(1);
});

test('the events that already reloaded the registry still do', async () => {
  await dispatch(SERVER_EVENTS.PLUGINS_INSTALLED);
  expect(reload).toHaveBeenCalledTimes(1);
  reload.mockClear();
  await dispatch(SERVER_EVENTS.PLUGINS_UPDATED);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('the reload is told which app a change is about, and that nobody knows when it is not said', async () => {
  const about = async (data?: string) => {
    reload.mockClear();
    invalidateQueriesForServerEvent(
      SERVER_EVENTS.PLUGINS_GRANTS_CHANGED,
      { invalidateQueries: vi.fn() },
      data,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reload).toHaveBeenCalledOnce();
    return reload.mock.calls[0]?.[0];
  };
  expect(await about(JSON.stringify({ name: 'notes', granted: [] }))).toEqual([
    'notes',
  ]);
  // A withdrawn permission may be behind it, so every app stops (`null`).
  for (const data of [undefined, '{', 'null', '{"name":7}', '{"name":""}'])
    expect(await about(data)).toBeNull();
});

test('an unrelated plugin event does not reload the registry', async () => {
  await dispatch(SERVER_EVENTS.PLUGINS_UPDATES_AVAILABLE);
  expect(reload).not.toHaveBeenCalled();
});

test.each([
  SERVER_EVENTS.PLUGINS_INSTALLED,
  SERVER_EVENTS.PLUGINS_UPDATED,
  SERVER_EVENTS.PLUGINS_GRANTS_CHANGED,
])('refreshes Project Pane and host-action queries after %s', async (event) => {
  const invalidations = await dispatch(event);
  expect(invalidations).toHaveBeenCalledWith({ queryKey: ['projects'] });
});

test('plugin removal withdraws cached inventory, Project panes, layouts, Agents, and loaded frames', async () => {
  const invalidations = await dispatch(SERVER_EVENTS.PLUGINS_REMOVED);
  for (const key of ['plugins', 'projects', 'layouts', 'agents'])
    expect(invalidations).toHaveBeenCalledWith({ queryKey: [key] });
  expect(reload).toHaveBeenCalledOnce();
});

/**
 * Authority model E-7 (S3 SQ-6): Turn off must stop code already running in
 * open windows, not only new fetches. The admission event rebuilds the
 * registry, which skips the now-disabled plugin, so it is unloaded.
 */
test('turning a plugin off or on rebuilds the loaded registry and re-reads the list', async () => {
  const invalidations = await dispatch(
    SERVER_EVENTS.PLUGINS_BROWSER_ADMISSION_CHANGED,
  );
  expect(invalidations).toHaveBeenCalledWith({ queryKey: ['plugins'] });
  expect(reload).toHaveBeenCalledOnce();
  // Only this event is an app's switch; its panel says so from then on.
  expect(reload.mock.calls[0]?.[1]).toBe(true);
  reload.mockClear();
  await dispatch(SERVER_EVENTS.PLUGINS_REMOVED);
  expect(reload.mock.calls[0]?.[1]).toBe(false);
});

/**
 * Authority model E-7: a window whose stream was down when a plugin was
 * turned off never got the admission event. On reconnect the registry
 * compares admission and rebuilds if it changed; the unconditional rebuild
 * still is not replayed.
 */
test('a reconnect reconciles plugin admission without an unconditional registry rebuild', async () => {
  const queryClient = { invalidateQueries: vi.fn() };
  invalidateQueriesForMissedServerEvents(
    queryClient as never,
    'http://station.test',
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reconcile).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
});

/** A window that never listed a plugin may have missed its first install. */
test('a reconnect with no plugin listed yet reads the list again', async () => {
  const { turnOff } = registry;
  registry.turnOff = undefined;
  reconcile.mockClear();
  try {
    invalidateQueriesForMissedServerEvents(
      { invalidateQueries: vi.fn() } as never,
      'http://station.test',
    );
    await vi.waitFor(() =>
      expect(registry.readAgainQuietly).toHaveBeenCalledOnce(),
    );
    expect(reconcile).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  } finally {
    registry.turnOff = turnOff;
  }
});
