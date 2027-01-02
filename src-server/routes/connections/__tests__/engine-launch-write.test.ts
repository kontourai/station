/**
 * `engineLaunchWriteRefusal` is shared by `PUT /api/connections/:id` and
 * `PUT /config/app`. The route tests drive it through both routes; these cases
 * pin the unchanged-value and path checks directly.
 */
import type { Context } from 'hono';
import { describe, expect, test } from 'vitest';
import { engineLaunchWriteRefusal } from '../engine-launch-write.js';

const context = {
  json: (body: unknown, status?: number) =>
    new Response(JSON.stringify(body), { status }),
} as unknown as Context;

const program =
  process.platform === 'win32' ? 'C:\\tools\\codex.exe' : '/opt/codex';

describe('a write to an engine program', () => {
  test('a value sent back unchanged passes', () => {
    expect(
      engineLaunchWriteRefusal(
        context,
        'codex',
        { binaryPath: program },
        { binaryPath: program },
      ),
    ).toBeUndefined();
    // The empty value a read shows for an invalid saved path.
    expect(
      engineLaunchWriteRefusal(
        context,
        'codex',
        { binaryPath: '' },
        { binaryPath: 'relative' },
      ),
    ).toBeUndefined();
    expect(engineLaunchWriteRefusal(context, 'codex', {}, {})).toBeUndefined();
  });

  test('an engine with no configurable program refuses a program', () => {
    expect(engineLaunchWriteRefusal(context, 'acp', {}, {})).toBeUndefined();
    expect(
      engineLaunchWriteRefusal(context, 'acp', { binaryPath: program }, {})
        ?.status,
    ).toBe(400);
  });

  test('an invalid new path is refused with 400', () => {
    const invalid = engineLaunchWriteRefusal(
      context,
      'codex',
      { binaryPath: 'relative' },
      { binaryPath: program },
    );
    expect(invalid?.status).toBe(400);
  });
});
