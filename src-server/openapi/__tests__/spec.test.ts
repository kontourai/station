import { describe, expect, test } from 'vitest';
import { buildOpenApiSpec } from '../spec.js';

describe('buildOpenApiSpec', () => {
  test('every local schema reference resolves in the generated document', () => {
    const spec = buildOpenApiSpec();
    const unresolved: string[] = [];
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        if (
          key === '$ref' &&
          typeof child === 'string' &&
          child.startsWith('#/')
        ) {
          let target: unknown = spec;
          for (const encoded of child.slice(2).split('/')) {
            const part = encoded.replaceAll('~1', '/').replaceAll('~0', '~');
            target =
              target && typeof target === 'object'
                ? (target as Record<string, unknown>)[part]
                : undefined;
          }
          if (target === undefined) unresolved.push(child);
        } else visit(child);
      }
    };
    visit(spec);
    expect(unresolved).toEqual([]);
  });

  test('describes retained recovery with required fresh consent and pending responses', () => {
    const spec = buildOpenApiSpec();
    expect(
      spec.paths['/api/plugins/{name}/recovery-preview']!.get!.responses,
    ).toHaveProperty('409');
    const recovery = spec.paths['/api/plugins/{name}/recover']!.post!;
    expect(recovery.requestBody!.content['application/json'].schema.$ref).toBe(
      '#/components/schemas/PluginRecovery',
    );
    expect(Object.keys(recovery.responses)).toEqual(
      expect.arrayContaining(['202', '409', '503']),
    );
    const schema = spec.components.schemas.PluginRecovery as {
      required: string[];
      properties: { consent: { required: string[] } };
    };
    expect(schema.required).toEqual(
      expect.arrayContaining(['recoveryRevision', 'consent']),
    );
    expect(schema.properties.consent.required).toContain('grantRevision');
  });

  test('documents registry trust refusal at acquisition and recovery seams', () => {
    const spec = buildOpenApiSpec();
    for (const path of [
      '/api/registry/plugins/install',
      '/api/plugins/preview',
      '/api/plugins/install',
      '/api/plugins/{name}/update',
      '/api/plugins/{name}/recover',
    ]) {
      expect(spec.paths[path]!.post!.responses).toMatchObject({
        409: { description: expect.stringMatching(/trust/i) },
      });
    }
  });

  test('introduces the target and covers every topic with a description', () => {
    const spec = buildOpenApiSpec();
    expect(spec.info.description).toContain('GET /api/system/identity');
    expect(spec.info.description).toContain('Authorization: Bearer');
    expect(spec.tags[0].name).toBe('server');
    const topics = new Set(spec.tags.map((tag) => tag.name));
    for (const item of Object.values(spec.paths)) {
      for (const op of [item.get, item.post, item.put, item.delete]) {
        if (op) expect(topics.has(op.tags[0])).toBe(true);
      }
    }
    expect(spec.components.schemas.AgentCatalogResponse).toMatchObject({
      properties: {
        data: { items: { properties: { unavailableFix: { type: 'object' } } } },
      },
    });
    for (const path of ['/agents', '/api/skills/local', '/api/skills/import']) {
      const responses = spec.paths[path].post!.responses;
      expect(responses).toHaveProperty('201');
      expect(responses).not.toHaveProperty('200');
    }
  });

  test('omits browser protocols, privileged recovery and server control mutations', () => {
    const { paths, components } = buildOpenApiSpec();
    expect(
      Object.keys(paths).filter((path) =>
        /command-effects|pairing|bootstrap/.test(path),
      ),
    ).toEqual([]);
    expect(paths['/api/system/core-update']).toBeUndefined();
    expect(components.schemas.ServerUpdateState).toMatchObject({
      required: expect.arrayContaining(['supported', 'progress']),
    });
  });

  test.each(['/api/tasks', '/api/orchestration/delegations'])(
    'documents the bounded list size for %s',
    (path) => {
      expect(buildOpenApiSpec().paths[path].get?.parameters).toContainEqual({
        name: 'limit',
        in: 'query',
        schema: { type: 'integer', minimum: 1, maximum: 100 },
      });
    },
  );

  test('a Fleet check requires a saved connection and distinguishes reachability from permission', () => {
    const spec = buildOpenApiSpec();
    const check = spec.paths['/api/environments/peers/readiness'].get!;
    expect(
      check.parameters?.map(({ name, required }) => [name, required]),
    ).toEqual([
      ['environmentId', true],
      ['updatedAt', true],
    ]);
    expect(check.responses).toMatchObject({
      200: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/PeerReadinessResponse' },
          },
        },
      },
      403: { description: expect.stringContaining('access:manage') },
      404: { description: expect.stringContaining('Station Fleet') },
      409: { description: expect.stringContaining('changed') },
      429: { description: expect.stringContaining('Retry-After') },
    });
    expect(spec.components.schemas.PeerReadinessResponse).toMatchObject({
      properties: {
        data: {
          properties: {
            readiness: {
              properties: {
                status: {
                  enum: expect.arrayContaining([
                    'online',
                    'unconfirmed',
                    'unreachable',
                  ]),
                },
              },
            },
          },
        },
      },
    });
  });

  test('includes the reviewed portability route set', () => {
    const spec = buildOpenApiSpec();

    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/config/app']).toBeDefined();
    expect(spec.paths['/agents']).toBeDefined();
    expect(spec.paths['/integrations']).toBeDefined();
    expect(spec.paths['/api/playbooks']).toBeUndefined();
    expect(spec.paths['/api/registry/plugins']).toBeDefined();
    expect(spec.paths['/api/plugins']).toBeDefined();
  });

  test('documents engine provenance, the program setting and configured environment names', () => {
    const spec = buildOpenApiSpec();
    expect(spec.paths['/api/connections/agents'].get?.responses).toMatchObject({
      200: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/EngineInventoryResponse' },
          },
        },
      },
    });
    expect(spec.components.schemas.EngineInventoryResponse).toMatchObject({
      properties: {
        data: {
          items: {
            properties: {
              addedBy: { const: 'station' },
              config: {
                properties: {
                  envConfigured: { type: 'array', items: { type: 'string' } },
                  binaryPath: { type: 'string' },
                },
              },
            },
          },
        },
      },
    });
  });

  test('includes request schemas for mutating operations', () => {
    const spec = buildOpenApiSpec();

    expect(
      spec.paths['/config/app']!.put!.requestBody!.content['application/json']
        .schema.$ref,
    ).toBe('#/components/schemas/AppConfigUpdate');
    expect(
      spec.paths['/integrations/{id}']!.put!.requestBody!.content[
        'application/json'
      ].schema.$ref,
    ).toBe('#/components/schemas/IntegrationUpdate');
    expect(
      spec.paths['/api/plugins/install']!.post!.requestBody!.content[
        'application/json'
      ].schema.$ref,
    ).toBe('#/components/schemas/PluginInstall');
    expect(spec.components.schemas.IntegrationUpdate).toBeDefined();
    expect(spec.components.schemas.PlaybookOutcome).toBeUndefined();
  });

  test('describes the skills routes, including command/variables and usage', () => {
    const spec = buildOpenApiSpec();

    expect(spec.paths['/api/skills']).toBeDefined();
    expect(
      spec.paths['/api/skills/{name}']!.put!.requestBody!.content[
        'application/json'
      ].schema.$ref,
    ).toBe('#/components/schemas/SkillUpdate');
    expect(spec.paths['/api/skills/{name}/run']!.post).toBeDefined();
    expect(
      spec.paths['/api/skills/{name}/outcome']!.post!.requestBody!.content[
        'application/json'
      ].schema.$ref,
    ).toBe('#/components/schemas/SkillOutcome');
    expect(
      spec.paths['/api/skills/import']!.post!.requestBody!.content[
        'application/json'
      ].schema.$ref,
    ).toBe('#/components/schemas/SkillImport');
    // The declaration is described, not just referenced by name.
    expect(JSON.stringify(spec.components.schemas.SkillUpdate)).toContain(
      'enabled',
    );
  });

  test('documents the statuses the skills routes actually answer with', () => {
    const spec = buildOpenApiSpec();

    expect(
      Object.keys(spec.paths['/api/skills/{name}']!.put!.responses),
    ).toContain('409');
    expect(
      Object.keys(spec.paths['/api/skills/import']!.post!.responses),
    ).toEqual(expect.arrayContaining(['201', '207']));
    expect(
      Object.keys(spec.paths['/api/skills/{name}/run']!.post!.responses),
    ).toEqual(expect.arrayContaining(['404', '503']));
  });

  test('every templated path declares its required path parameters', () => {
    const spec = buildOpenApiSpec();

    const missing = Object.entries(spec.paths)
      .filter(([path]) => path.includes('{'))
      .filter(([path, item]) => {
        const expected = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
        const declared = (
          (item as { parameters?: Array<{ name: string }> }).parameters ?? []
        ).map((parameter) => parameter.name);
        return expected.some((name) => !declared.includes(name));
      })
      .map(([path]) => path);

    expect(missing).toEqual([]);
    expect(spec.paths['/api/skills/{name}'].parameters).toEqual([
      { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
    ]);
  });
});
