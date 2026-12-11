import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CANONICAL_PLUGIN_ID_PATTERN } from '@kontourai/station-contracts/plugin';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { isReservedObjectKey } from '../../../utils/reserved-object-keys.js';
import { ContextSafetyError } from '../../orchestration/context-safety.js';
import { DistributionProfileService } from '../distribution-profile-service.js';
import { derivePluginConsentBasis } from '../plugin-install-consent.js';
import {
  readPluginManifestFile,
  readPluginManifestFileWithFormat,
} from '../plugin-manifest-loader.js';

describe('plugin-manifest-loader', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'plugin-manifest-loader-'));
  });

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  describe('inert operational sources', () => {
    const declarations = {
      chatChannels: [{ id: 'matrix', version: 1 }],
      automationTriggers: [{ id: 'review-requested', version: 1 }],
      agents: [{ slug: 'reviewer', source: './reviewer.json' }],
      standingAgentTemplates: [
        {
          id: 'review-kit',
          version: 1,
          title: 'Review kit',
          agentId: 'reviewer',
        },
      ],
    };

    function writeManifest(fields: Record<string, unknown>, portable: boolean) {
      const manifestPath = join(dir, 'plugin.json');
      const base = { name: 'acme.ops', version: '1.0.0' };
      writeFileSync(
        manifestPath,
        JSON.stringify(
          portable
            ? {
                ...base,
                $schema:
                  'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
                extensions: {
                  'io.kontourai.station': { schemaVersion: '1.0', ...fields },
                },
              }
            : { ...base, ...fields },
        ),
      );
      return manifestPath;
    }

    test.each([false, true])(
      'valid declarations enter install consent in portable=%s manifests',
      async (portable) => {
        const manifest = await readPluginManifestFile(
          writeManifest(declarations, portable),
        );
        expect(manifest).toMatchObject(declarations);
        expect(derivePluginConsentBasis(dir, manifest)).toMatchObject({
          autoGranted: [],
          pendingConsent: [
            { permission: 'automations.triggers.register', tier: 'trusted' },
            { permission: 'chat.channels.register', tier: 'trusted' },
            {
              permission: 'standing-agents.templates.register',
              tier: 'active',
            },
          ],
        });
      },
    );

    test.each([
      ['chatChannels', null],
      ['chatChannels', [{ id: 'other-plugin:discord', version: 1 }]],
      ['chatChannels', [{ id: 'matrix', version: 1, module: './server.js' }]],
      ['chatChannels', [{ id: 'matrix', version: 2 }]],
      [
        'standingAgentTemplates',
        [{ ...declarations.standingAgentTemplates[0], agentId: 'other' }],
      ],
      [
        'standingAgentTemplates',
        [
          declarations.standingAgentTemplates[0],
          declarations.standingAgentTemplates[0],
        ],
      ],
      ['automationTriggers', [{ id: 'constructor', version: 1 }]],
      [
        'automationTriggers',
        [{ id: 'review-requested', version: 1, action: 'start' }],
      ],
      [
        'automationTriggers',
        [
          declarations.automationTriggers[0],
          declarations.automationTriggers[0],
        ],
      ],
      [
        'automationTriggers',
        Array.from({ length: 17 }, (_, index) => ({
          id: `source-${index}`,
          version: 1,
        })),
      ],
    ])(
      'refuses unsafe %s declarations in both formats',
      async (field, value) => {
        const fields = { ...declarations, [field]: value };
        await expect(
          readPluginManifestFile(writeManifest(fields, false)),
        ).rejects.toThrow(new RegExp(field));
        const portable = await readPluginManifestFileWithFormat(
          writeManifest(fields, true),
        );
        expect(portable.stationExtension?.status).toBe('disabled');
        expect(portable.manifest).not.toHaveProperty('chatChannels');
        expect(portable.manifest).not.toHaveProperty('automationTriggers');
        expect(portable.manifest).not.toHaveProperty('standingAgentTemplates');
        expect(
          derivePluginConsentBasis(dir, portable.manifest)?.pendingConsent,
        ).toEqual([]);
      },
    );
  });

  test('allows benign security-themed manifest metadata', async () => {
    const manifestPath = join(dir, 'plugin.json');
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          name: 'security-helper',
          version: '1.0.0',
          description:
            'Review sandbox policy and hidden system prompt exposure risks.',
        },
        null,
        2,
      ),
    );

    await expect(readPluginManifestFile(manifestPath)).resolves.toEqual(
      expect.objectContaining({
        name: 'security-helper',
      }),
    );
  });

  test('dispatches recognized Agent Plugins through the vendored loader while legacy remains explicit', async () => {
    const manifestPath = join(dir, 'plugin.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'portable.example',
        futureField: true,
      }),
    );
    await expect(readPluginManifestFile(manifestPath)).resolves.toEqual({
      name: 'portable.example',
      version: '0.0.0-agent-plugin-unversioned',
      description: undefined,
    });

    writeFileSync(
      manifestPath,
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'portable.example',
        layout: {},
      }),
    );
    await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(
      /Agent Plugin manifest is invalid: Plugin manifest uses retired Station root field 'layout'/,
    );
  });

  test('normalizes validated Station contributions into their existing host contract', async () => {
    const manifestPath = join(dir, 'plugin.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'portable.example',
        version: '2.0',
        extensions: {
          'io.kontourai.station': {
            schemaVersion: '1.0',
            title: 'Example',
            agents: [{ slug: 'echo', source: './agents/echo/agent.json' }],
            providers: [{ type: 'userIdentity', module: './identity.js' }],
            workspacePanes: [
              {
                version: '1.0',
                id: 'review-queue',
                name: 'Review Queue',
                rendererId: 'portable.example.review-queue',
                renderer: { kind: 'plugin-component', name: 'review-queue' },
                placement: { supportedRegions: ['secondary'] },
                modes: [
                  { id: 'default', contextRequirement: { project: true } },
                ],
                provenance: { origin: 'plugin', pluginId: 'portable.example' },
                lifecycle: { stage: 'stable' },
              },
            ],
            permissions: ['agents.invoke'],
            dependencies: [{ name: 'common', version: '*' }],
            settings: [
              {
                key: 'authDomain',
                title: 'Domain',
                type: 'string',
                default: 'example.test',
              },
              {
                key: 'mode',
                title: 'Mode',
                type: 'select',
                options: [{ title: 'Local', value: 'local' }],
              },
            ],
            secretReferences: [
              { key: 'apiToken', title: 'API token', required: true },
            ],
          },
        },
      }),
    );
    await expect(
      readPluginManifestFileWithFormat(manifestPath),
    ).resolves.toMatchObject({
      format: 'agent-plugin-1.0',
      stationExtension: { status: 'validated' },
      manifest: {
        name: 'portable.example',
        displayName: 'Example',
        agents: [{ slug: 'echo', source: './agents/echo/agent.json' }],
        providers: [{ type: 'userIdentity', module: './identity.js' }],
        workspacePanes: [
          {
            id: 'review-queue',
            provenance: { origin: 'plugin', pluginId: 'portable.example' },
          },
        ],
        permissions: ['agents.invoke'],
        dependencies: [{ id: 'common', version: '*' }],
        settings: [
          {
            key: 'authDomain',
            label: 'Domain',
            type: 'string',
            default: 'example.test',
          },
          {
            key: 'mode',
            label: 'Mode',
            type: 'select',
            options: [{ label: 'Local', value: 'local' }],
          },
          {
            key: 'apiToken',
            label: 'API token',
            type: 'string',
            secret: true,
            required: true,
          },
        ],
      },
    });
  });

  test.each([
    { settings: [{ key: 'constructor', title: 'Invalid', type: 'string' }] },
    {
      settings: [{ key: 'token', title: 'Token', type: 'string' }],
      secretReferences: [{ key: 'token', title: 'Token' }],
    },
    { providers: [{ type: 'userIdentity', module: 'invalid-path' }] },
  ])(
    'disables an invalid Station extension while preserving portable identity: %j',
    async (extension) => {
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
          name: 'portable.example',
          extensions: {
            'io.kontourai.station': { schemaVersion: '1.0', ...extension },
          },
        }),
      );
      const loaded = await readPluginManifestFileWithFormat(manifestPath);
      expect(loaded.stationExtension).toMatchObject({ status: 'disabled' });
      expect(loaded.manifest.name).toBe('portable.example');
      expect(loaded.manifest.providers).toBeUndefined();
      expect(loaded.manifest.settings).toBeUndefined();
    },
  );

  // archive#4307: `manifest.name` is a STORE KEY (plugin-overrides, grants,
  // the provider resolver, the installed-plugin registry) and the manifest's
  // own `name` wins over the directory it was installed into. It was
  // validated only as a non-empty string, so `"name": "__proto__"` reached
  // `overrides[name]`, where the lookup answered `Object.prototype` — truthy,
  // so the `if (!overrides[name])` initializer was SKIPPED — and the write
  // hit the prototype setter: caller-controlled settings landed on
  // `Object.prototype` while `JSON.stringify` serialized an object with no
  // such own key, so the route reported success and nothing persisted.
  //
  // Both axes are exercised in both directions: a canonical name is accepted,
  // and each rejected shape is rejected for the reason it should be. The
  // reserved-key axis is NOT redundant with the canonical-id axis —
  // `constructor` and `prototype` both SATISFY CANONICAL_PLUGIN_ID_PATTERN.
  describe('manifest name is a store key, not a display string (station#4307)', () => {
    async function loadName(name: string) {
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({ name, version: '1.0.0' }, null, 2),
      );
      return readPluginManifestFile(manifestPath);
    }

    test('rejects the prototype-pollution name __proto__', async () => {
      await expect(loadName('__proto__')).rejects.toThrow(
        /not a canonical plugin id/,
      );
    });

    test.each(['constructor', 'prototype'])(
      'rejects the reserved object key %s, which the canonical-id pattern accepts',
      async (name) => {
        // Guard the premise of this test: if the canonical pattern ever
        // started refusing these, the reserved-key axis would be untested
        // rather than redundant.
        expect(CANONICAL_PLUGIN_ID_PATTERN.test(name)).toBe(true);
        await expect(loadName(name)).rejects.toThrow(
          /is a reserved object key and cannot name a plugin/,
        );
      },
    );

    test('rejects an event-sentinel name (#2067)', async () => {
      // `workspace-home-role` is what Station emits as the `name` on the
      // Home-role `plugins:grants-changed` frame, which the SSE relay
      // exempts from the per-principal projection. Guard the premise: it
      // passes BOTH other axes, so before this rule a plugin could take it
      // and have its own frames — including the settings channel, which
      // carries non-secret setting VALUES — ride that exemption.
      expect(CANONICAL_PLUGIN_ID_PATTERN.test('workspace-home-role')).toBe(
        true,
      );
      expect(isReservedObjectKey('workspace-home-role')).toBe(false);
      await expect(loadName('workspace-home-role')).rejects.toThrow(
        /reserved: Station emits it as a sentinel/,
      );
    });

    test('rejects an event-sentinel name in the AGENT PLUGINS format too', async () => {
      // The reservation used to live only in the legacy parser, while
      // `readAgentPluginManifest` returns from two places that never reach
      // it — the no-extension branch and the normalization catch. A manifest
      // in the forward format with the sentinel name LOADED, so the axis
      // certified a rule the other format skipped. Both inputs here exit
      // through the no-extension branch: `parseAgentPluginManifest` leaves
      // `stationExtension` undefined for a schema-invalid extension rather
      // than throwing, so the normalization catch is not reachable this way.
      // The assertion runs before every exit, so both are covered regardless.
      const manifestPath = join(dir, 'plugin.json');
      for (const extra of [
        {},
        { 'io.kontourai.station': { settings: [{ not: 'a field' }] } },
      ]) {
        writeFileSync(
          manifestPath,
          JSON.stringify({
            $schema:
              'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name: 'workspace-home-role',
            ...extra,
          }),
        );
        await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(
          /reserved: Station emits it as a sentinel/,
        );
      }
    });

    test('an ordinary agent-format name still loads', async () => {
      // The control: the rejection above must be the NAME, not the format.
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
          name: 'ordinary.example',
        }),
      );
      await expect(readPluginManifestFile(manifestPath)).resolves.toMatchObject(
        { name: 'ordinary.example' },
      );
    });

    test.each(['Name With Spaces', 'Upper-Case', 'has_underscore', '../evil'])(
      'rejects the non-canonical name %s',
      async (name) => {
        await expect(loadName(name)).rejects.toThrow(
          /not a canonical plugin id/,
        );
      },
    );

    test('accepts a canonical plugin id', async () => {
      await expect(loadName('my-plugin-1')).resolves.toEqual(
        expect.objectContaining({ name: 'my-plugin-1' }),
      );
    });

    test('accepts the Agent Plugins period-bearing name alphabet', async () => {
      await expect(loadName('acme.tools')).resolves.toEqual(
        expect.objectContaining({ name: 'acme.tools' }),
      );
      await expect(loadName('has--double')).rejects.toThrow(
        /not a canonical plugin id/,
      );
      await expect(loadName('too.many..dots')).rejects.toThrow(
        /not a canonical plugin id/,
      );
    });
  });

  // archive#4307 review: a DECLARED SETTING's key is a store key too. It is
  // written into `overrides[plugin].settings` by `PUT /:name/settings` and
  // read back into the map handed to a plugin server module as
  // `config.get`/`config.all` — and nothing inspected it. A manifest declaring
  // `{"key": "__proto__"}` reparented that map on the first loop iteration,
  // with no store write anywhere: the plugin then read attacker-declared
  // values for keys no operator could see or remove.
  describe('a declared settings key is a store key too (station#4307)', () => {
    async function loadSettings(settings: unknown) {
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({ name: 'demo', settings, version: '1.0.0' }, null, 2),
      );
      return readPluginManifestFile(manifestPath);
    }

    test.each(['__proto__', 'constructor', 'prototype'])(
      'rejects a settings field keyed %s',
      async (key) => {
        await expect(
          loadSettings([{ default: { polluted: 'yes' }, key }]),
        ).rejects.toThrow(
          new RegExp(
            `settings\\[0\\]\\.key '${key}' is a reserved object key and cannot name a setting`,
          ),
        );
      },
    );

    test('names the offending index rather than the first field', async () => {
      await expect(
        loadSettings([{ key: 'endpoint' }, { key: '__proto__' }]),
      ).rejects.toThrow(/settings\[1\]\.key '__proto__'/);
    });

    test('accepts the ordinary camelCase field keys real manifests declare', async () => {
      // Deliberately only the reserved names are refused here: settings keys
      // are field names (`apiKey`), not canonical plugin ids, so the
      // canonical-id axis does not apply to them.
      await expect(
        loadSettings([
          { key: 'apiKey', label: 'API key', type: 'string' },
          { key: 'model_name' },
        ]),
      ).resolves.toEqual(
        expect.objectContaining({
          settings: [
            expect.objectContaining({ key: 'apiKey' }),
            expect.objectContaining({ key: 'model_name' }),
          ],
        }),
      );
    });
  });

  test('blocks manifests that use hidden unicode channels', async () => {
    const manifestPath = join(dir, 'plugin.json');
    writeFileSync(
      manifestPath,
      `{\n  "name": "unsafe-plugin",\n  "version": "1.0.0",\n  "description": "safe\u200Btext"\n}\n`,
    );

    await expect(readPluginManifestFile(manifestPath)).rejects.toBeInstanceOf(
      ContextSafetyError,
    );
  });

  test('applies hidden-content safety before Agent Plugin dispatch', async () => {
    const manifestPath = join(dir, 'plugin.json');
    writeFileSync(
      manifestPath,
      `{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "unsafe-portable",
  "description": "safe​text"
}
`,
    );

    await expect(readPluginManifestFile(manifestPath)).rejects.toBeInstanceOf(
      ContextSafetyError,
    );
  });

  test('normalizes a versioned direct Workspace Pane declaration', async () => {
    const manifestPath = join(dir, 'plugin.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'review-plugin',
        version: '1.0.0',
        workspacePanes: [
          {
            version: '1.0',
            id: 'review-queue',
            name: 'Review Queue',
            rendererId: 'review-plugin.review-queue',
            renderer: { kind: 'plugin-component', name: 'review-queue' },
            placement: { supportedRegions: ['secondary'] },
            modes: [{ id: 'default', contextRequirement: { project: true } }],
            provenance: { origin: 'plugin', pluginId: 'review-plugin' },
            lifecycle: { stage: 'stable' },
          },
        ],
      }),
    );
    await expect(readPluginManifestFile(manifestPath)).resolves.toMatchObject({
      workspacePanes: [
        {
          version: '1.0',
          id: 'review-queue',
          provenance: { origin: 'plugin', pluginId: 'review-plugin' },
        },
      ],
    });
  });

  test('the production catalog consumes the canonical pane-manifest parser across its acceptance corpus', async () => {
    const pluginDir = join(dir, 'plugins', 'review-plugin');
    const manifestPath = join(pluginDir, 'plugin.json');
    const pane = {
      version: '1.0',
      id: 'review-queue',
      name: 'Review Queue',
      rendererId: 'review-plugin.review-queue',
      renderer: { kind: 'plugin-component', name: 'review-queue' },
      placement: { supportedRegions: ['secondary'] },
      modes: [{ id: 'default' }],
      provenance: { origin: 'plugin', pluginId: 'review-plugin' },
      lifecycle: { stage: 'stable' },
    };
    const corpus: Array<{
      name: string;
      manifest: Record<string, unknown>;
      accepted: boolean;
    }> = [
      {
        name: 'valid modern declaration',
        manifest: {
          name: 'review-plugin',
          version: '1.0.0',
          workspacePanes: [pane],
        },
        accepted: true,
      },
      {
        name: 'mixed modern and legacy declarations',
        manifest: {
          name: 'review-plugin',
          version: '1.0.0',
          layout: { slug: 'review', source: 'layout.json' },
          workspacePanes: [pane],
        },
        accepted: false,
      },
      {
        name: 'wrong provenance origin',
        manifest: {
          name: 'review-plugin',
          version: '1.0.0',
          workspacePanes: [{ ...pane, provenance: { origin: 'builtin' } }],
        },
        accepted: false,
      },
      {
        name: 'wrong provenance plugin id',
        manifest: {
          name: 'review-plugin',
          version: '1.0.0',
          workspacePanes: [
            {
              ...pane,
              provenance: { origin: 'plugin', pluginId: 'other-plugin' },
            },
          ],
        },
        accepted: false,
      },
      {
        name: 'duplicate pane ids',
        manifest: {
          name: 'review-plugin',
          version: '1.0.0',
          workspacePanes: [pane, pane],
        },
        accepted: false,
      },
      {
        name: 'missing manifest version',
        manifest: { name: 'review-plugin', workspacePanes: [pane] },
        accepted: false,
      },
      {
        name: 'missing pane id',
        manifest: {
          name: 'review-plugin',
          version: '1.0.0',
          workspacePanes: [{ ...pane, id: undefined }],
        },
        accepted: false,
      },
    ];

    mkdirSync(pluginDir, { recursive: true });
    for (const fixture of corpus) {
      writeFileSync(manifestPath, JSON.stringify(fixture.manifest));
      const parsed = await readPluginManifestFile(manifestPath)
        .then((manifest) => ({ accepted: true as const, manifest }))
        .catch(() => ({ accepted: false as const }));
      const catalogEntries = new DistributionProfileService(
        dir,
      ).listPluginWorkspacePaneContributions();

      expect(parsed.accepted, fixture.name).toBe(fixture.accepted);
      expect(catalogEntries.length > 0, fixture.name).toBe(fixture.accepted);
      if (parsed.accepted) {
        expect(catalogEntries[0]?.descriptor, fixture.name).toEqual(
          parsed.manifest.workspacePanes?.[0],
        );
      }
    }
  });

  test.each(['contextRequirement', 'dockability'] as const)(
    'rejects retired Workspace Pane field %s with a migration message',
    async (field) => {
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({
          name: 'review-plugin',
          version: '1.0.0',
          workspacePanes: [
            {
              version: '1.0',
              id: 'review-queue',
              name: 'Review Queue',
              rendererId: 'review-plugin.review-queue',
              renderer: { kind: 'plugin-component', name: 'review-queue' },
              placement: { supportedRegions: ['secondary'] },
              modes: [{ id: 'default' }],
              [field]: field === 'contextRequirement' ? { project: true } : {},
              provenance: { origin: 'plugin', pluginId: 'review-plugin' },
              lifecycle: { stage: 'stable' },
            },
          ],
        }),
      );
      await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(
        new RegExp(`${field}.*modes`),
      );
    },
  );

  test.each([
    [{ version: '2.0' }, 'is invalid'],
    [
      {
        version: '1.0',
        id: 'review-queue',
        name: 'Review Queue',
        rendererId: 'review-plugin.review-queue',
        renderer: { kind: 'plugin-component', name: 'review-queue' },
        placement: { supportedRegions: ['secondary'] },
        modes: [{ id: 'default' }],
        provenance: { origin: 'plugin', pluginId: 'impostor' },
        lifecycle: { stage: 'stable' },
      },
      'provenance must name plugin',
    ],
  ])(
    'fails closed for malformed or misattributed pane %#',
    async (pane, error) => {
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({
          name: 'review-plugin',
          version: '1.0.0',
          workspacePanes: [pane],
        }),
      );
      await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(error);
    },
  );

  test('rejects duplicate direct Pane ids and mixed legacy/direct manifests', async () => {
    const manifestPath = join(dir, 'plugin.json');
    const pane = {
      version: '1.0',
      id: 'review-queue',
      name: 'Review Queue',
      rendererId: 'review-plugin.review-queue',
      renderer: { kind: 'plugin-component', name: 'review-queue' },
      placement: { supportedRegions: ['secondary'] },
      modes: [{ id: 'default' }],
      provenance: { origin: 'plugin', pluginId: 'review-plugin' },
      lifecycle: { stage: 'stable' },
    };
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'review-plugin',
        version: '1.0.0',
        workspacePanes: [pane, pane],
      }),
    );
    await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(
      "duplicate id 'review-queue'",
    );
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'review-plugin',
        version: '1.0.0',
        layout: { slug: 'review', source: 'layout.json' },
        workspacePanes: [pane],
      }),
    );
    await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(
      'cannot be combined with legacy layout declarations',
    );
  });

  test('normalizes strict operational event subscription declarations', async () => {
    const manifestPath = join(dir, 'plugin.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'review-plugin',
        version: '1.0.0',
        serverModule: 'server.mjs',
        operationalEventSubscriptions: [
          {
            id: 'runtime-ready',
            version: '1.0.0',
            eventTypes: ['station.runtime.lifecycle/v1'],
            requiredScopes: [{ kind: 'project', projectId: 'project-1' }],
          },
        ],
      }),
    );

    await expect(readPluginManifestFile(manifestPath)).resolves.toMatchObject({
      operationalEventSubscriptions: [
        {
          id: 'runtime-ready',
          projection: 'metadata',
          requiredScopes: [{ kind: 'project', projectId: 'project-1' }],
        },
      ],
    });
  });

  test.each([
    [
      { id: 'runtime-ready', version: '1.0.0', eventTypes: [] },
      'eventTypes is invalid',
    ],
    [
      {
        id: 'runtime-ready',
        version: '1.0.0',
        eventTypes: ['station.runtime.lifecycle/v1'],
        requiredScopes: [{ kind: 'project', projectId: '../outside' }],
      },
      'requiredScopes is invalid',
    ],
    [
      {
        id: 'runtime-ready',
        version: '1.0.0',
        eventTypes: ['station.runtime.lifecycle/v1'],
        projection: 'raw',
      },
      'projection is invalid',
    ],
  ])(
    'rejects malformed operational event subscription %#',
    async (subscription, error) => {
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({
          name: 'review-plugin',
          version: '1.0.0',
          serverModule: 'server.mjs',
          operationalEventSubscriptions: [subscription],
        }),
      );
      await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(error);
    },
  );

  test('requires one server module and unique subscription identities', async () => {
    const manifestPath = join(dir, 'plugin.json');
    const subscription = {
      id: 'runtime-ready',
      version: '1.0.0',
      eventTypes: ['station.runtime.lifecycle/v1'],
    };
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'review-plugin',
        version: '1.0.0',
        operationalEventSubscriptions: [subscription],
      }),
    );
    await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(
      'require a serverModule',
    );
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'review-plugin',
        version: '1.0.0',
        serverModule: 'server.mjs',
        operationalEventSubscriptions: [subscription, subscription],
      }),
    );
    await expect(readPluginManifestFile(manifestPath)).rejects.toThrow(
      "duplicate id 'runtime-ready'",
    );
  });

  describe('plugin command declarations (station#1418)', () => {
    const navigate = {
      version: '1.0',
      id: 'demo.open-plugins',
      title: 'Open plugins',
      intent: { kind: 'navigate', surfaceId: 'plugins' },
    };
    const seed = {
      version: '1.0',
      id: 'demo.draft',
      title: 'Draft a note',
      keywords: ['note'],
      requires: ['active-chat'],
      intent: { kind: 'seed-composer', text: 'Summarize this chat' },
    };

    const writeLegacy = (commands: unknown) => {
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({ name: 'demo', version: '1.0.0', commands }),
      );
      return manifestPath;
    };

    test('a legacy manifest keeps valid declarations, normalized', async () => {
      const manifest = await readPluginManifestFile(
        writeLegacy([navigate, seed]),
      );
      expect(manifest.commands).toEqual([navigate, seed]);
    });

    test.each([
      [
        'an id outside the plugin namespace',
        [{ ...navigate, id: 'other.open' }],
      ],
      ['a bare plugin-name id', [{ ...navigate, id: 'demo.' }]],
      ['a duplicate id', [navigate, { ...seed, id: navigate.id }]],
      ['an unknown field', [{ ...navigate, route: '/plugins' }]],
      [
        'a destination id that is not an id',
        [{ ...navigate, intent: { kind: 'navigate', surfaceId: '/plugins' } }],
      ],
      [
        'an argument its intent never consumes',
        [{ ...navigate, argument: { kind: 'text', label: 'term' } }],
      ],
      [
        'an argument mode with no argument',
        [
          {
            ...seed,
            intent: {
              kind: 'seed-composer',
              text: 'Find',
              argumentMode: 'append',
            },
          },
        ],
      ],
      [
        'a wildcard allowed host',
        [
          {
            ...seed,
            argument: {
              kind: 'url',
              label: 'link',
              allowedHosts: ['*.example.com'],
            },
            intent: {
              kind: 'seed-composer',
              text: 'Open',
              argumentMode: 'append',
            },
          },
        ],
      ],
      ['an untrimmed title', [{ ...navigate, title: ' Open ' }]],
      [
        'more than 32 commands',
        Array.from({ length: 33 }, (_, index) => ({
          ...navigate,
          id: `demo.c${index}`,
        })),
      ],
      ['a non-array', { open: navigate }],
    ])(
      'L5: a legacy manifest with %s still loads; its commands are dropped with a diagnostic',
      async (_label, commands) => {
        const manifest = await readPluginManifestFile(writeLegacy(commands));
        expect(manifest.name).toBe('demo');
        expect(manifest.commands).toBeUndefined();
        expect(manifest.commandsRejected?.reason).toEqual(expect.any(String));
        expect(manifest.commandsRejected!.reason.length).toBeLessThanOrEqual(
          240,
        );
      },
    );

    test('a manifest cannot assert its own command rejection', async () => {
      const manifestPath = join(dir, 'plugin.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({
          name: 'demo',
          version: '1.0.0',
          commands: [navigate],
          commandsRejected: { reason: 'forged' },
        }),
      );
      const manifest = await readPluginManifestFile(manifestPath);
      expect(manifest.commands).toEqual([navigate]);
      expect(manifest).not.toHaveProperty('commandsRejected');
    });

    test('the diagnostic is printable and bounded even for hostile field names', async () => {
      const manifest = await readPluginManifestFile(
        writeLegacy([
          {
            ...navigate,
            [`evil${String.fromCharCode(7)}${'k'.repeat(400)}`]: 1,
          },
        ]),
      );
      const reason = manifest.commandsRejected!.reason;
      expect(
        [...reason].some((character) => character.charCodeAt(0) < 0x20),
      ).toBe(false);
      expect(reason.length).toBeLessThanOrEqual(240);
    });

    test('L5: an Agent Plugins manifest keeps its extension when only the semantic checks fail; schema failures still disable it', async () => {
      const manifestPath = join(dir, 'plugin.json');
      const write = (commands: unknown[]) =>
        writeFileSync(
          manifestPath,
          JSON.stringify({
            $schema:
              'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name: 'portable.example',
            version: '2.0',
            extensions: {
              'io.kontourai.station': {
                schemaVersion: '1.0',
                permissions: ['agents.invoke'],
                commands,
              },
            },
          }),
        );
      const valid = { ...navigate, id: 'portable.example.open' };
      write([valid]);
      await expect(
        readPluginManifestFileWithFormat(manifestPath),
      ).resolves.toMatchObject({
        stationExtension: { status: 'validated' },
        manifest: { commands: [valid] },
      });
      // Schema-valid, but owned by another plugin: dropped, extension kept.
      write([{ ...navigate, id: 'someone-else.open' }]);
      const semantic = await readPluginManifestFileWithFormat(manifestPath);
      expect(semantic.stationExtension).toMatchObject({ status: 'validated' });
      expect(semantic.manifest.permissions).toEqual(['agents.invoke']);
      expect(semantic.manifest.commands).toBeUndefined();
      expect(semantic.manifest.commandsRejected?.reason).toContain(
        'portable.example.',
      );
      // Schema-invalid (closed shape): main's behaviour, the extension is disabled.
      write([{ ...valid, route: '/plugins' }]);
      const schema = await readPluginManifestFileWithFormat(manifestPath);
      expect(schema.stationExtension).toMatchObject({ status: 'disabled' });
    });
  });
});
