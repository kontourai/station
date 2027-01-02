import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, test } from 'vitest';
import {
  AGENT_PLUGIN_MANIFEST_SCHEMA_1_0,
  AGENT_PLUGIN_MCP_SCHEMA_1_0,
  isAgentPluginName,
  STATION_AGENT_PLUGIN_EXTENSION_ID,
} from '../agent-plugin.js';
import { LAYOUT_CATALOG_ITEM_ID_PATTERN } from '../distribution.js';
import { isCanonicalPluginId } from '../plugin.js';

describe('Agent Plugins 1.0 identity contract', () => {
  test('pins the published portable schemas and Station namespace', () => {
    expect(AGENT_PLUGIN_MANIFEST_SCHEMA_1_0).toBe(
      'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    );
    expect(AGENT_PLUGIN_MCP_SCHEMA_1_0).toBe(
      'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    );
    expect(STATION_AGENT_PLUGIN_EXTENSION_ID).toBe('io.kontourai.station');
  });

  test('uses the Agent Plugins name alphabet at Station storage boundaries', () => {
    for (const name of ['a', 'my-plugin', 'acme.tools', 'lint3r']) {
      expect(isAgentPluginName(name)).toBe(true);
      expect(isCanonicalPluginId(name)).toBe(true);
    }
    expect(
      LAYOUT_CATALOG_ITEM_ID_PATTERN.test('plugin:acme.tools:pane-home'),
    ).toBe(true);
    for (const name of [
      '',
      'My-Plugin',
      '-start',
      'end-',
      'has--double',
      'too.many..dots',
      'a'.repeat(65),
    ]) {
      expect(isAgentPluginName(name)).toBe(false);
      expect(isCanonicalPluginId(name)).toBe(false);
    }
  });

  test('keeps the Station namespace closed and rejects retired layout keys', () => {
    const schema = JSON.parse(
      readFileSync(
        new URL(
          '../../../../schemas/agent-plugins/io.kontourai.station-1.0.schema.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    const validate = new Ajv2020({ strict: true, allErrors: true }).compile(
      schema,
    );
    expect(
      validate({
        schemaVersion: '1.0',
        title: 'Acme tools',
        permissions: ['network.fetch'],
        commands: [
          {
            version: '1.0',
            id: 'acme.tools.open',
            title: 'Open tools',
            intent: { kind: 'navigate', surfaceId: 'tools' },
          },
        ],
        dependencies: [{ name: 'acme.shared', version: '^1.0.0' }],
        secretReferences: [{ key: 'api-key', title: 'API key' }],
        workspacePanes: [{ version: '1.0', id: 'home' }],
        providers: [{ type: 'model', module: './provider.js' }],
      }),
    ).toBe(true);
    for (const retired of [
      { schemaVersion: '1.0', layout: {} },
      { schemaVersion: '1.0', layouts: [] },
      {
        schemaVersion: '1.0',
        providers: [
          { type: 'model', module: './provider.js', layout: 'legacy' },
        ],
      },
      {
        schemaVersion: '1.0',
        settings: [
          { key: 'retries', title: 'Retries', type: 'number', default: '3' },
        ],
      },
      {
        schemaVersion: '1.0',
        providers: [
          { type: 'model', module: './provider.js', moduel: './typo.js' },
        ],
      },
      {
        schemaVersion: '1.0',
        commands: [
          {
            version: '1.0',
            id: 'acme.tools.open',
            title: 'Open tools',
            intent: {
              kind: 'navigate',
              surfaceId: 'tools',
              route: 'javascript:alert(1)',
            },
          },
        ],
      },
      {
        schemaVersion: '1.0',
        secretReferences: [
          { key: 'api-key', title: 'API key', value: 'plaintext' },
        ],
      },
    ]) {
      expect(validate(retired)).toBe(false);
    }
  });
});

test('review reader upgrade leaves portable Skills independent of the closed Station namespace', () => {
  const schema = JSON.parse(
    readFileSync(
      'schemas/agent-plugins/io.kontourai.station-1.0.schema.json',
      'utf8',
    ),
  );
  const portable = JSON.parse(
    readFileSync('schemas/agent-plugins/1.0.0/plugin.schema.json', 'utf8'),
  );
  const manifest = JSON.parse(
    readFileSync('examples/unblock-review/package/plugin.json', 'utf8'),
  );
  const station = manifest.extensions[STATION_AGENT_PLUGIN_EXTENSION_ID];
  const previous = structuredClone(schema);
  delete previous.properties.review;
  delete previous.dependentSchemas;
  const compile = (value: object) =>
    new Ajv2020({ strict: true }).compile(value);
  const validate = compile(schema);
  expect(compile(portable)(manifest)).toBe(true);
  expect(compile(previous)(station)).toBe(false);
  expect(validate(station)).toBe(true);
  const revision = {
    name: manifest.name,
    version: manifest.version,
    packageDigest: `sha256:${'a'.repeat(64)}`,
  };
  const withLineage = (item: object) =>
    validate({ ...station, review: { ...station.review, lineage: [item] } });
  expect(withLineage(revision)).toBe(true);
  expect(withLineage({ ...revision, project: 'local' })).toBe(false);
  expect(withLineage({ ...revision, packageDigest: 'unknown' })).toBe(false);
  expect(validate({ ...station, serverModule: './run.js' })).toBe(false);
  expect(validate({ schemaVersion: '1.0' })).toBe(true);
  for (const change of [
    { version: '2.0' },
    { agent: 'private' },
    { script: 'run' },
    { skills: [{ name: '../escape' }] },
  ]) {
    expect(
      validate({ ...station, review: { ...station.review, ...change } }),
    ).toBe(false);
  }
});
