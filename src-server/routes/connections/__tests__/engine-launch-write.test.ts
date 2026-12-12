/**
 * `engineLaunchWriteRefusal` is shared by `PUT /api/connections/:id` and
 * `PUT /config/app`. The route tests drive it through both routes; these cases
 * pin what a route cannot easily reach: the preview with no live binding, and
 * the exact typed refusal.
 */
import type { Context } from 'hono';
import { describe, expect, test } from 'vitest';
import type { FeaturePreviewSelector } from '../../../services/feature-previews/feature-preview-registry.js';
import { engineLaunchWriteRefusal } from '../engine-launch-write.js';

const context = {
  json: (body: unknown, status?: number) =>
    new Response(JSON.stringify(body), { status }),
} as unknown as Context;

const on: FeaturePreviewSelector = {
  select: (branches) => branches.enabled(),
};
const off: FeaturePreviewSelector = {
  select: (branches) => branches.disabled(),
};

const program =
  process.platform === 'win32' ? 'C:\\tools\\codex.exe' : '/opt/codex';
const other =
  process.platform === 'win32' ? 'C:\\tools\\other.exe' : '/opt/other';

describe('the engine-launch-settings preview on a program change', () => {
  test.each([
    ['off', off],
    ['not bound', undefined],
  ])(
    'a changed program is refused with the typed 404 while the preview is %s',
    async (_state, preview) => {
      for (const incoming of [{ binaryPath: other }, {}]) {
        const refused = engineLaunchWriteRefusal(
          context,
          'codex',
          incoming,
          { binaryPath: program },
          preview,
        );
        expect(refused?.status).toBe(404);
        expect(await refused?.json()).toEqual({
          success: false,
          error:
            'Enable Engine program and environment in Settings → Advanced → Feature previews.',
          code: 'feature_preview_disabled',
          previewId: 'engine-launch-settings',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
          persisted: false,
        });
      }
      // Setting one where none was saved is a change too.
      expect(
        engineLaunchWriteRefusal(
          context,
          'codex',
          { binaryPath: program },
          {},
          preview,
        )?.status,
      ).toBe(404);
    },
  );

  test('a value sent back unchanged passes while the preview is off', () => {
    expect(
      engineLaunchWriteRefusal(
        context,
        'codex',
        { binaryPath: program },
        { binaryPath: program },
        off,
      ),
    ).toBeUndefined();
    // The empty value a read shows for an invalid saved path.
    expect(
      engineLaunchWriteRefusal(
        context,
        'codex',
        { binaryPath: '' },
        { binaryPath: 'relative' },
        off,
      ),
    ).toBeUndefined();
    expect(
      engineLaunchWriteRefusal(context, 'codex', {}, {}, undefined),
    ).toBeUndefined();
  });

  test('an engine with no configurable program is not part of the preview', () => {
    expect(
      engineLaunchWriteRefusal(context, 'acp', {}, {}, off),
    ).toBeUndefined();
  });

  test('with the preview on, a change reaches the checks after it', async () => {
    // An invalid new path is the route's own 400, not the preview's 404.
    const invalid = engineLaunchWriteRefusal(
      context,
      'codex',
      { binaryPath: 'relative' },
      { binaryPath: program },
      on,
    );
    expect(invalid?.status).toBe(400);
  });
});
