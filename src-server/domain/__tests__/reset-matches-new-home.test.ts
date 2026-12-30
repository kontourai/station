/**
 * "Reset Station settings" clears a setting by sending `null` for it. What a
 * Station then does must be what a brand-new Station does. It was not for two
 * settings the loader writes into a new home: clearing them left a value no
 * new home has. This compares every clearable setting rather than those two,
 * so the next setting written into a new home is covered the day it is added.
 */
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  APP_SETTINGS_REGISTRY,
  type SettingDefinition,
} from '@kontourai/station-contracts/settings-registry';
import { afterEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { replaceRuntimeTemplateVariables } from '../../runtime/agents/runtime-template-variables.js';
import { ConfigLoader, DEFAULT_SYSTEM_PROMPT } from '../config-loader.js';

const makeTempDir = trackTempDirs();
const loaders: ConfigLoader[] = [];
afterEach(() => {
  for (const loader of loaders.splice(0)) loader.dispose();
});

function open(home: string) {
  const loader = new ConfigLoader({ projectHomeDir: home });
  loaders.push(loader);
  return loader;
}

const definitions: readonly SettingDefinition[] = APP_SETTINGS_REGISTRY;

/** Everything `null` clears, as `buildStationResetPlan` selects it. */
const CLEARABLE = definitions.filter(
  ({ key, required, nullable }) =>
    !required &&
    !nullable &&
    // A record of the first run with its own forward-only route, no setting.
    key !== 'firstRun',
);

/** What Station works with: the stored value, else the registry's default. */
const inForce = (config: AppConfig, definition: SettingDefinition) =>
  config[definition.key] ?? definition.defaultValue;

test('clearing every setting leaves a Station that behaves like a new one', async () => {
  const home = makeTempDir('station-reset-');
  const fresh = await open(home).loadAppConfig();

  await open(home).updateAppConfig(
    Object.fromEntries(CLEARABLE.map(({ key }) => [key, null])) as never,
  );
  const afterReset = await open(home).loadAppConfig();

  const differing = CLEARABLE.filter(
    (definition) =>
      JSON.stringify(inForce(afterReset, definition)) !==
      JSON.stringify(inForce(fresh, definition)),
  ).map(({ key }) => key);
  expect(differing).toEqual([]);
});

test('resetting template variables restores the Assistant name and leaves shared instructions blank', async () => {
  const home = makeTempDir('station-reset-');
  const fresh = await open(home).loadAppConfig();
  await open(home).updateAppConfig({
    templateVariables: [
      ...(fresh.templateVariables ?? []),
      { key: 'TEAM', type: 'static', value: 'Garden' },
    ],
  });

  await open(home).updateAppConfig({ templateVariables: null } as never);

  const config = await open(home).loadAppConfig();
  expect(config.systemPrompt).toBe('');
  const prompt = replaceRuntimeTemplateVariables(DEFAULT_SYSTEM_PROMPT, config);
  expect(prompt).toContain('You are Station,');
  expect(prompt).not.toContain('{{AGENT_NAME}}');
});

test('an emptied list of template variables is a choice and stays empty', async () => {
  const home = makeTempDir('station-reset-');
  await open(home).updateAppConfig({ templateVariables: [] });

  expect((await open(home).loadAppConfig()).templateVariables).toEqual([]);
});
