import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { getRequestListener } from '@hono/node-server';
import { createStationTempDir } from '@kontourai/station-shared/temp-dir';
import { context, metrics, propagation, trace } from '@opentelemetry/api';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';

type Values = Array<{ key: string; value: Record<string, unknown> }>;
interface ExportedSpan {
  name: string;
  kind: number;
  traceState?: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Values;
  events: Array<{ name: string; attributes: Values }>;
  links: unknown[];
  status: Record<string, unknown>;
}

const plain = (values: Values) =>
  Object.fromEntries(
    values.map(({ key, value }) => [key, Object.values(value)[0]]),
  );

// Everything a person could be recognised by, or a key be read from.
const PRIVATE =
  /garden-planner|notes\.md|robin|made-up-key|greenhouse|203\.0\.113\.9|MadeUpBrowser|private-job|vendor=caller/;

test('a request record says which kind of request it was, how it ended and how long it took', async () => {
  const homeDir = await createStationTempDir('request-records');
  const bodies: string[] = [];
  const collector = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    bodies.push(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  const app = new Hono();
  const station = http.createServer(getRequestListener(app.fetch));
  try {
    await Promise.all(
      [collector, station].map((server) =>
        once(server.listen(0, '127.0.0.1'), 'listening'),
      ),
    );
    const [collectorPort, stationPort] = [collector, station].map((server) => {
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('loopback servers did not bind TCP');
      return address.port;
    });
    vi.stubEnv('STATION_HOME', homeDir);
    vi.stubEnv('STATION_ROOT', '');
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', '');
    vi.stubEnv('OTEL_TRACES_SAMPLER', 'always_on');
    const telemetry = await import('../telemetry.js');
    const shutdown = new AbortController();
    try {
      await telemetry.initializeTelemetry({
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collectorPort}`,
        },
        homeDir,
        appConfig: {},
        log: () => {},
      });
      // Loaded after the providers, as Station does, so its counters count.
      const { installStationEnvelopeMarker } = await import(
        '../runtime/bootstrap/runtime-http.js'
      );
      installStationEnvelopeMarker(app as never);
      app.get('/api/projects/:slug/files', (c) => c.json({ ok: true }));
      app.post('/scheduler/jobs/:target/run', (c) =>
        c.json({ ok: false }, 409),
      );
      const { request: sendRequest }: typeof import('node:http') =
        createRequire(import.meta.url)('http');
      for (const [method, path] of [
        [
          'GET',
          '/api/projects/garden-planner/files?path=%2FUsers%2Frobin%2Fnotes.md&token=made-up-key',
        ],
        ['POST', '/scheduler/jobs/private-job/run?name=robin'],
        ['GET', '/nowhere/garden-planner'],
      ]) {
        await new Promise<void>((resolve, reject) => {
          const request = sendRequest(
            {
              hostname: '127.0.0.1',
              port: stationPort,
              path,
              method,
              headers: {
                Host: 'greenhouse.tail1234.ts.net',
                'User-Agent': 'MadeUpBrowser/1',
                'X-Forwarded-For': '203.0.113.9',
                tracestate: 'vendor=caller',
                Authorization: 'Bearer made-up-key',
              },
            },
            (response) => {
              response.once('error', reject);
              response.once('end', resolve);
              response.resume();
            },
          );
          request.once('error', reject);
          request.end();
        });
      }
      // Measurements: a Project's name is not one of their labels.
      const [{ FileStorageAdapter }, { ProjectService }] = await Promise.all([
        import('../domain/file-storage-adapter.js'),
        import('../services/projects/project-service.js'),
      ]);
      const projects = new ProjectService(new FileStorageAdapter(homeDir));
      await projects.createProject({
        name: 'Garden planner',
        slug: 'garden-planner',
      });
      await projects.updateProject('garden-planner', { name: 'Robin' });
      await projects.setProjectLifecycle('garden-planner', undefined);
      await projects.deleteProject('garden-planner');
      const chat = trace.getTracer('station').startSpan('station.chat', {
        attributes: {
          'station.agent': 'planner',
          'station.conversation_id': 'garden-planner-1',
          'station.tokens.input': 12,
        },
      });
      chat.addEvent('tool-call', {
        'tool.name': 'read_file',
        'tool.input': '/Users/robin/notes.md',
      });
      const error = new TypeError('cannot read /Users/robin/notes.md');
      chat.recordException(error);
      chat.setStatus({ code: 2, message: error.message });
      chat.end();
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

    const spans = bodies.flatMap((body) => {
      const payload = JSON.parse(body) as {
        resourceSpans?: Array<{ scopeSpans: Array<{ spans: ExportedSpan[] }> }>;
      };
      return (payload.resourceSpans ?? []).flatMap(({ scopeSpans }) =>
        scopeSpans.flatMap((scope) => scope.spans),
      );
    });
    const records = (kind: number) =>
      spans
        .filter((span) => span.kind === kind)
        .map(({ name, attributes }) => ({ name, ...plain(attributes) }));
    const [incoming, outgoing, internal] = [2, 3, 1];
    expect(records(incoming)).toEqual([
      {
        name: 'GET /api/projects/:slug/files',
        'http.request.method': 'GET',
        'http.response.status_code': 200,
        'http.route': '/api/projects/:slug/files',
      },
      {
        name: 'POST /scheduler/jobs/:target/run',
        'http.request.method': 'POST',
        'http.response.status_code': 409,
        'http.route': '/scheduler/jobs/:target/run',
      },
      {
        name: 'GET',
        'http.request.method': 'GET',
        'http.response.status_code': 404,
      },
    ]);
    expect(records(outgoing)).toEqual(
      [
        ['GET', 200],
        ['POST', 409],
        ['GET', 404],
      ].map(([method, status]) =>
        expect.objectContaining({
          name: method,
          'http.request.method': method,
          'http.response.status_code': status,
          'server.address': '127.0.0.1',
          'server.port': stationPort,
        }),
      ),
    );
    expect(records(internal)).toEqual([
      {
        name: 'station.chat',
        'station.agent': 'planner',
        'station.tokens.input': 12,
      },
    ]);
    const chat = spans.find((span) => span.kind === internal);
    expect(
      chat?.events.map(({ name, attributes }) => [name, plain(attributes)]),
    ).toEqual([
      ['tool-call', { 'tool.name': 'read_file' }],
      ['exception', { 'exception.type': 'TypeError' }],
    ]);
    expect(chat?.status).toEqual({ code: 2 });
    for (const span of spans) {
      expect(BigInt(span.endTimeUnixNano)).toBeGreaterThanOrEqual(
        BigInt(span.startTimeUnixNano),
      );
    }
    for (const operation of ['create', 'update', 'lifecycle', 'delete'])
      expect(bodies.join('\n')).toMatch(
        new RegExp(`"key":"operation","value":\\{"stringValue":"${operation}"`),
      );
    expect(bodies.join('\n')).toContain('station.project.operations');
    // Measurements go to the same collector, so they are read as well.
    expect(bodies.join('\n').match(PRIVATE)).toBeNull();
  } finally {
    await Promise.all(
      [station, collector].map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
    );
    context.disable();
    metrics.disable();
    propagation.disable();
    trace.disable();
    vi.unstubAllEnvs();
    await rm(homeDir, { recursive: true, force: true });
  }
}, 30_000);
