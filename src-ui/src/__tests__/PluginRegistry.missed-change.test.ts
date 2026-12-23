/** @vitest-environment jsdom */

import { afterEach, expect, test, vi } from 'vitest';
import { PluginRegistry } from '../core/PluginRegistry';

const STATION = 'http://localhost:3000';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A registry that loaded `before`, on a Station that now answers `now`. */
async function returningTab(now: () => Response) {
  const before = [{ name: 'notes', version: '1.0.0', hasBundle: false }];
  let answer = () => Response.json({ plugins: before });
  const reads = vi.fn(async () => answer());
  vi.stubGlobal('fetch', reads);
  const registry = new PluginRegistry();
  registry.setApiBase(STATION);
  await registry.initialize();
  answer = now;
  reads.mockClear();
  const reload = vi.spyOn(registry, 'reload').mockResolvedValue('ready');
  await registry.reloadIfInventoryChanged();
  return { reads, reload };
}

test.each([
  ['turned off', [{ name: 'notes', version: '1.0.0', browserDisabled: true }]],
  ['removed', []],
  ['updated', [{ name: 'notes', version: '1.1.0', hasBundle: false }]],
])('a plugin %s while the tab was away is noticed', async (_, plugins) => {
  const { reload } = await returningTab(() => Response.json({ plugins }));
  expect(reload).toHaveBeenCalledOnce();
});

test('an unchanged list costs one read and disposes nothing', async () => {
  const { reads, reload } = await returningTab(() =>
    Response.json({
      plugins: [{ name: 'notes', version: '1.0.0', hasBundle: false }],
    }),
  );
  expect(reads).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
});

test('a list that cannot be read changes nothing', async () => {
  const { reload } = await returningTab(() =>
    Response.json({ error: 'busy' }, { status: 503 }),
  );
  expect(reload).not.toHaveBeenCalled();
});
