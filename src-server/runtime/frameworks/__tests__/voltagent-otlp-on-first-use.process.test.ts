import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { scaleLivenessMs } from '../../../../scripts/lib/liveness-scale.mjs';

/**
 * The 2.11.0 VoltAgent patch loads the OTLP exporters and serializers only
 * when they are first needed (each copy of the OTLP transformer
 * costs megabytes of heap, and VoltAgent's tree holds several). Importing
 * VoltAgent, as the server does at boot, must load none of them. The remote
 * export itself is covered by the VoltOps control cases in
 * voltagent-managed-telemetry.test.ts.
 *
 * Each case runs in a fresh process, where a module hook records every
 * module Node loads, through `import` or `require`.
 */
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const OTLP =
  /\/@opentelemetry\/(otlp-transformer|exporter-logs-otlp-http|exporter-trace-otlp-http)\//;

function importProbe(load: string) {
  const script = `
    import { createRequire, registerHooks } from 'node:module';
    const loaded = new Set();
    const requests = [];
    globalThis.fetch = async (url) => {
      requests.push(String(url));
      return new Response(null, { status: 503 });
    };
    registerHooks({
      load(url, context, next) {
        const match = ${OTLP}.exec(url);
        if (match) loaded.add(match[1]);
        return next(url, context);
      },
    });
    const require = createRequire(${JSON.stringify(`${root}package.json`)});
    ${load}
    if (typeof core.VoltAgentObservability !== 'function') {
      throw new Error('VoltAgent did not load');
    }
    // Join the same cache read the upstream import waits on before fetching.
    const registry = core.ModelProviderRegistry.getInstance();
    await registry.ensureCacheLoaded();
    const automatic = requests.splice(0);
    const providers = registry.listProviders();
    const modules = [...loaded].sort();
    // Exercise the real refresh path against the offline recorder.
    await registry.refreshRegistry(true).then(
      () => { throw new Error('Expected the fixture 503'); },
      (error) => { if (!error.message.includes('503')) throw error; },
    );
    process.stdout.write(JSON.stringify({ automatic, providers, modules, requests }));
  `;
  const output = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        // A user's recent cache would suppress the first refresh.
        HOME: `${root}package.json`,
        USERPROFILE: `${root}package.json`,
      },
      encoding: 'utf8',
      timeout: scaleLivenessMs(20_000),
      windowsHide: true,
    },
  );
  return JSON.parse(output) as Record<
    'automatic' | 'providers' | 'modules' | 'requests',
    string[]
  >;
}

describe('VoltAgent startup', () => {
  test.each([
    ['ESM', "const core = await import('@voltagent/core');"],
    ['CommonJS', "const core = require('@voltagent/core');"],
  ])('imports %s without OTLP or a catalog download', (_format, load) => {
    const result = importProbe(load);
    expect(result.modules).toEqual([]);
    expect(result.providers).toContain('openai');
    expect(result.automatic).toEqual([]);
    expect(result.requests).toEqual(['https://models.dev/api.json']);
  });

  test('OTLP modules are seen by the hook when one is required directly (control)', () => {
    // Proves the hook sees these packages at all, so an empty list above
    // is not a hook that never fires.
    expect(
      importProbe(
        "const core = await import('@voltagent/core');" +
          "require('@opentelemetry/exporter-trace-otlp-http');",
      ).modules,
    ).toContain('exporter-trace-otlp-http');
  });
});
