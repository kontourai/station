import type { loadOtelSdkDependencies } from './telemetry-sdk.cjs';

type TraceExporter = InstanceType<
  ReturnType<typeof loadOtelSdkDependencies>['OTLPTraceExporter']
>;
type RequestRecord = Parameters<TraceExporter['export']>[0][number];
type Attributes = RequestRecord['attributes'];

/** OpenTelemetry's SpanKind.CLIENT: a request Station itself sent. */
const OUTGOING = 2;

/** What may leave: which kind of request, how it ended, and who worked on it. */
const KEPT = [
  'http.request.method',
  'http.response.status_code',
  'http.route',
  'http.status_code',
  'error.type',
  'rpc.system',
  'rpc.service',
  'rpc.method',
  'gen_ai.operation.name',
  'gen_ai.usage.input_tokens',
  'gen_ai.usage.output_tokens',
  'station.agent',
  'station.tokens.input',
  'station.tokens.output',
] as const;
const KEPT_OUTGOING = [...KEPT, 'server.address', 'server.port'] as const;
const KEPT_ON_EVENTS = ['exception.type', 'tool.name'] as const;

function only(attributes: Attributes, keys: readonly string[]): Attributes {
  return Object.fromEntries(
    keys.flatMap((key) =>
      attributes[key] === undefined ? [] : [[key, attributes[key]]],
    ),
  );
}

/** Never the library's own name: it can hold the path as it was called. */
function recordName(span: RequestRecord): string {
  const { attributes } = span;
  const method = attributes['http.request.method'];
  if (method) {
    const route = attributes['http.route'];
    return route ? `${method} ${route}` : String(method);
  }
  const service = attributes['rpc.service'];
  if (service) return [service, attributes['rpc.method']].join('.');
  return span.instrumentationScope.name === 'station'
    ? span.name
    : span.instrumentationScope.name;
}

function withoutCallerState<
  T extends ReturnType<RequestRecord['spanContext']> | undefined,
>(context: T): T {
  if (!context) return context;
  const { traceState: _fromTheCaller, ...own } = context;
  return own as T;
}

/**
 * A request record as it leaves for a collector: which kind of request it was,
 * how it ended and how long it took. The path as called, its query, the caller,
 * the name Station was called by, the browser and the text of an error stay
 * here. This is a list of what is kept, so a field a library adds later stays
 * here too.
 */
export function requestRecordForExport(span: RequestRecord): RequestRecord {
  const context = withoutCallerState(span.spanContext());
  return {
    name: recordName(span),
    kind: span.kind,
    spanContext: () => context,
    parentSpanContext: withoutCallerState(span.parentSpanContext),
    startTime: span.startTime,
    endTime: span.endTime,
    duration: span.duration,
    ended: span.ended,
    status: { code: span.status.code },
    attributes: only(
      span.attributes,
      span.kind === OUTGOING ? KEPT_OUTGOING : KEPT,
    ),
    events: span.events.map(({ name, time, attributes }) => ({
      name,
      time,
      attributes: only(attributes ?? {}, KEPT_ON_EVENTS),
    })),
    links: [],
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}
