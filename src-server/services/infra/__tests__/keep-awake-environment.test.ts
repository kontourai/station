/** #6864: the program that holds the computer awake gets no Station secrets. */
import { EventEmitter } from 'node:events';
import { afterEach, expect, test, vi } from 'vitest';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn,
}));

import { KeepAwake } from '../keep-awake.js';

afterEach(() => vi.unstubAllEnvs());

test('the production spawn is given a scrubbed environment', () => {
  vi.stubEnv('STATION_INTERNAL_API_TOKEN', 'synthetic-boot-token');
  vi.stubEnv('STATION_UI_BOOTSTRAP_TOKEN', 'synthetic-ui-token');
  spawn.mockReturnValue(Object.assign(new EventEmitter(), { kill: vi.fn() }));
  new KeepAwake({
    readAppConfig: () => ({ keepComputerAwake: true }),
    working: () => true,
    logger: { info: vi.fn(), warn: vi.fn() },
  }).check();
  expect(spawn).toHaveBeenCalledTimes(1);
  const [command, , options] = spawn.mock.calls[0]!;
  expect(command).toBe('/usr/bin/caffeinate');
  // An absent `env` would inherit the server's.
  expect(options.env).toBeTypeOf('object');
  expect(JSON.stringify(options.env)).not.toContain('synthetic-');
  expect(options.env.PATH).toBe(process.env.PATH);
});
