import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  type BuiltinAgentEngineBinding,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { recordAdoptedBuiltinEngine } from '../builtin-engine-adoption.js';

/**
 * The behavior this recording exists for: an unchosen home adopts its only
 * capable engine, and from then on readiness must not be able to take it back.
 * Today that is exactly what happens — a second engine becoming ready made the
 * resolver's ambiguity rule withdraw the first (2026-10-22), so the built-in
 * assistant stopped working because a DIFFERENT engine's credentials were
 * repaired.
 */

function bindingFor(connectionId: string): BuiltinAgentEngineBinding {
  return {
    connectionId: engineConnectionId(connectionId),
    matrix: resolveEngineCapabilityMatrix(connectionId, {
      engineId: 'opencode',
    }),
  };
}

const makeTempDir = trackTempDirs();

function createRecorder(stored: Partial<AppConfig> = {}) {
  const mutateAppConfig = vi.fn(
    async (mutate: (current: AppConfig) => Partial<AppConfig>) => {
      Object.assign(stored, mutate({ ...stored } as AppConfig));
      return stored as AppConfig;
    },
  );
  return { configLoader: { mutateAppConfig }, mutateAppConfig, stored };
}

describe('recordAdoptedBuiltinEngine', () => {
  test('records the adopted engine when the home has never chosen one', async () => {
    const { configLoader, mutateAppConfig, stored } = createRecorder();

    const recorded = await recordAdoptedBuiltinEngine({
      configLoader,
      explicitConnectionId: undefined,
      binding: bindingFor('opencode'),
    });

    expect(recorded).toBe('opencode');
    expect(mutateAppConfig).toHaveBeenCalledTimes(1);
    expect(stored).toEqual({ builtinAgentEngineConnectionId: 'opencode' });
  });

  test.each([
    engineConnectionId('claude'),
    engineConnectionId('opencode'),
    null,
  ])(
    'keeps a choice of %s saved after the binding was resolved',
    async (chosen) => {
      // The snapshot said "nothing chosen"; the file no longer does.
      const home = makeTempDir('station-engine-choice-');
      const configLoader = new ConfigLoader({ projectHomeDir: home });
      try {
        const snapshot = await configLoader.loadAppConfig();
        expect(snapshot.builtinAgentEngineConnectionId).toBeUndefined();
        await configLoader.updateAppConfig({
          builtinAgentEngineConnectionId: chosen,
        });

        const recorded = await recordAdoptedBuiltinEngine({
          configLoader,
          explicitConnectionId: snapshot.builtinAgentEngineConnectionId,
          binding: bindingFor('opencode'),
        });
        expect(recorded).toBeUndefined();

        expect(
          (await configLoader.loadAppConfig()).builtinAgentEngineConnectionId,
        ).toBe(chosen);
      } finally {
        await configLoader.dispose();
      }
    },
  );

  test('never overwrites an explicit engine choice', async () => {
    // The user already answered, and a later resolution that would prefer a
    // different engine must not rewrite that answer.
    const { configLoader, mutateAppConfig } = createRecorder();

    await recordAdoptedBuiltinEngine({
      configLoader,
      explicitConnectionId: engineConnectionId('claude'),
      binding: bindingFor('opencode'),
    });

    expect(mutateAppConfig).not.toHaveBeenCalled();
  });

  test('never overwrites an explicit Station choice', async () => {
    // `null` is "the user chose Station's own engine", which is not the same
    // as "nothing chosen" — the distinction the resolver itself rests on.
    const { configLoader, mutateAppConfig } = createRecorder();

    await recordAdoptedBuiltinEngine({
      configLoader,
      explicitConnectionId: null,
      binding: bindingFor('opencode'),
    });

    expect(mutateAppConfig).not.toHaveBeenCalled();
  });

  test('writes nothing when readiness adopted no engine', async () => {
    // No capable engine, or genuine ambiguity: not an adoption, so nothing is
    // recorded and the state stays exactly as undecided as it was.
    const { configLoader, mutateAppConfig } = createRecorder();

    await recordAdoptedBuiltinEngine({
      configLoader,
      explicitConnectionId: undefined,
      binding: null,
    });

    expect(mutateAppConfig).not.toHaveBeenCalled();
  });

  test('a home that cannot be written still runs on the resolved binding', async () => {
    const { configLoader } = createRecorder();
    configLoader.mutateAppConfig.mockRejectedValue(
      new Error('EROFS: read-only file system'),
    );
    const warn = vi.fn();

    await expect(
      recordAdoptedBuiltinEngine({
        configLoader,
        explicitConnectionId: undefined,
        binding: bindingFor('opencode'),
        logger: { warn },
      }),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
  });
});
