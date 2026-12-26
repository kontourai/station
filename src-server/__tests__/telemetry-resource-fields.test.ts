import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import { platform } from 'node:os';
import { createStationTempDir } from '@kontourai/station-shared/temp-dir';
import { context, metrics, propagation, trace } from '@opentelemetry/api';
import { expect, test, vi } from 'vitest';

type Attributes = Array<{ key: string; value: { stringValue?: string } }>;

test('the real SDK describes a Station to its collector only with the fields the guide lists', async () => {
  const homeDir = await createStationTempDir('otel-resource-fields');
  const received = new Map<string, Attributes[]>();
  const collector = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      resourceSpans?: Array<{ resource: { attributes: Attributes } }>;
      resourceMetrics?: Array<{ resource: { attributes: Attributes } }>;
    };
    const path = request.url ?? '';
    received.set(path, [
      ...(received.get(path) ?? []),
      ...[
        ...(payload.resourceSpans ?? []),
        ...(payload.resourceMetrics ?? []),
      ].map(({ resource }) => resource.attributes),
    ]);
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  try {
    await once(collector.listen(0, '127.0.0.1'), 'listening');
    const address = collector.address();
    if (!address || typeof address === 'string')
      throw new Error('collector did not bind TCP');
    vi.stubEnv('STATION_HOME', homeDir);
    vi.stubEnv('STATION_ROOT', '');
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', '');
    vi.stubEnv('OTEL_SERVICE_NAME', '');
    vi.stubEnv('OTEL_TRACES_SAMPLER', 'always_on');
    // Even an environment that asks for every detector adds nothing.
    vi.stubEnv('OTEL_NODE_RESOURCE_DETECTORS', 'all');
    vi.stubEnv('OTEL_RESOURCE_ATTRIBUTES', 'deployment.name=greenhouse');
    const telemetry = await import('../telemetry.js');
    const shutdown = new AbortController();
    try {
      await telemetry.initializeTelemetry({
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${address.port}`,
        },
        homeDir,
        appConfig: {},
        log: () => {},
      });
      trace.getTracer('resource-fields').startSpan('one span').end();
      metrics.getMeter('resource-fields').createCounter('one_count').add(1);
      const task = telemetry.configuredTelemetryShutdownTask();
      if (!task)
        throw new Error('configured SDK did not register a shutdown task');
      await task.shutdown(shutdown.signal);
    } finally {
      shutdown.abort();
      await telemetry
        .configuredTelemetryShutdownTask()
        ?.shutdown(shutdown.signal);
    }

    expect([...received.keys()].sort()).toEqual(['/v1/metrics', '/v1/traces']);
    for (const resources of received.values()) {
      expect(resources.length).toBeGreaterThan(0);
      for (const attributes of resources) {
        expect(
          Object.fromEntries(
            attributes.map(({ key, value }) => [key, value.stringValue]),
          ),
        ).toEqual({
          'deployment.name': 'greenhouse',
          'os.type': platform(),
          'service.installation.id': expect.stringMatching(/^[0-9a-f]{64}$/),
          'service.name': 'station',
          'telemetry.sdk.language': 'nodejs',
          'telemetry.sdk.name': 'opentelemetry',
          'telemetry.sdk.version': expect.any(String),
        });
      }
    }
  } finally {
    await new Promise<void>((resolve) => collector.close(() => resolve()));
    context.disable();
    metrics.disable();
    propagation.disable();
    trace.disable();
    vi.unstubAllEnvs();
    await rm(homeDir, { recursive: true, force: true });
  }
});
