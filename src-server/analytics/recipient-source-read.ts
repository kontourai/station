import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import {
  CLIENT_PROTOCOL_HEADER,
  PUBLIC_STATION_HANDSHAKE_PATH,
  parsePublicStationHandshake,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import {
  type AnalyticsOperationalConsent,
  type PrivateUsageInvalidationCheckpoint,
  parseUsageExportPage,
  parseUsageInvalidationPage,
  USAGE_EXPORT_SOURCE_REVISION_HEADER,
  type UsageExportQuery,
} from '@kontourai/station-contracts/usage-export';
import {
  createPinnedLookup,
  type DnsAddress,
  resolvePublicAddress,
} from '@kontourai/station-shared/public-network';
import { z } from 'zod/v3';
import { readBoundedRequestBody } from '../security/bounded-request-body.js';
import { AuthorityObservationRejected } from '../services/identity/authority-observation.js';
import type { sourceDeliveryProofSchema } from './source-export-proof.js';
import { UsageExportRejected } from './usage-export-reader.js';

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
  );
const sequence = z.number().int().nonnegative().refine(Number.isSafeInteger);
export const recipientSourceReadInput = z
  .object({
    from: day,
    to: day,
    pageSize: z.number().int().min(1).max(100).optional(),
    cursor: z
      .string()
      .min(1)
      .max(2048)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    snapshot: z
      .object({
        streamEpoch: z.string().min(1).max(200),
        highWater: sequence,
        afterGlobalSequence: sequence,
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.from <= value.to &&
      Date.parse(value.to) - Date.parse(value.from) <= 365 * 86400000 &&
      (value.cursor !== undefined) === (value.snapshot !== undefined) &&
      (!value.snapshot ||
        value.snapshot.afterGlobalSequence <= value.snapshot.highWater),
  );

/**
 * One connection to a source, made to the address that was checked rather
 * than to the name a second time (the name could answer differently in
 * between). TLS still verifies the certificate against the source's name.
 */
export type SourceFetch = (
  url: string,
  init: RequestInit,
  selected: DnsAddress,
) => Promise<Response>;

/** Resolves a source's name to one public address, or throws. */
export type SourceAddressCheck = (hostname: string) => Promise<DnsAddress>;

export const RECIPIENT_SOURCE_PRIVATE_ADDRESS_REASON =
  "This source address is in a private network and can't be used.";

/**
 * A source address that resolves into a private network (loopback, private,
 * link-local, their IPv6 forms and IPv4 inside IPv6). It says nothing about
 * whether anything answers there: nothing is sent.
 */
export class RecipientSourceAddressRefused extends Error {
  readonly code = 'recipient_source_private_address' as const;
  readonly status = 403 as const;
  constructor() {
    super(RECIPIENT_SOURCE_PRIVATE_ADDRESS_REASON);
  }
}

/** Right before each connection: the name now, and only a public address. */
async function checkedSourceAddress(
  hostname: string,
  check: SourceAddressCheck,
): Promise<DnsAddress> {
  try {
    return await check(hostname);
  } catch (error) {
    if (error instanceof Error && error.message === 'disallowed_target')
      throw new RecipientSourceAddressRefused();
    throw new Error('Source read unavailable');
  }
}

/**
 * The production connection: HTTPS to the checked address, no redirects
 * followed, no proxy environment, no pooled connection and no second
 * lookup; the certificate is verified against the source's name.
 */
export const pinnedSourceFetch: SourceFetch = (url, init, selected) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:') {
      reject(new Error('Source transport is not authenticated HTTPS'));
      return;
    }
    const method = init.method ?? 'GET';
    const hostname = target.hostname.replace(/^\[|\]$/g, '');
    const request = httpsRequest(
      target,
      {
        method,
        // The name, not the address: the source is asked for by its name and
        // its certificate is checked against it.
        headers: {
          ...Object.fromEntries(new Headers(init.headers).entries()),
          host: target.host,
        },
        ...(isIP(hostname) ? {} : { servername: hostname }),
        ...(init.signal ? { signal: init.signal } : {}),
        agent: false,
        lookup: createPinnedLookup(selected),
        rejectUnauthorized: true,
      },
      (incoming) => {
        try {
          const status = incoming.statusCode ?? 0;
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (value === undefined) continue;
            for (const item of Array.isArray(value) ? value : [value])
              headers.append(name, item);
          }
          const empty = method === 'HEAD' || status === 204 || status === 304;
          if (empty) incoming.resume();
          const response = new Response(
            empty
              ? null
              : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>),
            { status, headers },
          );
          Object.defineProperty(response, 'url', { value: url });
          resolve(response);
        } catch (error) {
          incoming.destroy();
          reject(error);
        }
      },
    );
    request.on('error', reject);
    request.end();
  });

/** Person-approved HTTPS origin only. No peer, operator, provider or browser credential is forwarded. */
interface SourceReadInput {
  origin: string;
  stationId: string;
  approvalId: string;
  revision: number;
  scope: UsageExportQuery['scope'];
  /** From the decrypted receiving credential; the source grant must echo it exactly. */
  operationalConsent?: AnalyticsOperationalConsent;
  credential: string;
  proof: z.infer<typeof sourceDeliveryProofSchema>;
  assertLocalCurrent(): Promise<void>;
  assertSyncLocalCurrent?(): void;
  signal: AbortSignal;
  fetchImpl: SourceFetch;
  /** Asked right before every connection; see `checkedSourceAddress`. */
  checkAddress?: SourceAddressCheck;
}
/** A grant whose current consent differs from the receiving credential's is refused, never reinterpreted. */
function grantEcho(input: SourceReadInput) {
  return z
    .object({
      sourceApprovalId: z.literal(input.approvalId),
      revision: z.literal(input.revision),
      scope: z.literal(input.scope),
      ...(input.operationalConsent
        ? { operationalConsent: z.literal(input.operationalConsent) }
        : {}),
    })
    .strict();
}
async function connectSource(input: SourceReadInput) {
  const origin = new URL(input.origin);
  if (origin.protocol !== 'https:' || origin.origin !== input.origin)
    throw new Error('Source transport is not authenticated HTTPS');
  const transport = {
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  } as const;
  const receive = async (url: string, init: RequestInit, maxBytes: number) => {
    const selected = await checkedSourceAddress(
      origin.hostname,
      input.checkAddress ?? resolvePublicAddress,
    );
    const response = await input.fetchImpl(
      url,
      {
        ...transport,
        ...init,
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(10_000)]),
      },
      selected,
    );
    if (response.url !== url || response.redirected) {
      void response.body?.cancel();
      throw new Error('Source transport changed');
    }
    if (!response.ok) {
      void response.body?.cancel();
      if (init.headers && response.status === 410)
        throw new UsageExportRejected('usage_export_history_gap', 410);
      if (init.headers && [401, 403, 404, 409].includes(response.status))
        throw new AuthorityObservationRejected(403, 'authority_changed');
      throw new Error('Source read unavailable');
    }
    if (init.method === 'HEAD') {
      void response.body?.cancel();
      const expected = new Headers(init.headers).get(
        USAGE_EXPORT_SOURCE_REVISION_HEADER,
      );
      if (
        response.status !== 204 ||
        !/^(0|[1-9][0-9]*)$/.test(
          response.headers.get(USAGE_EXPORT_SOURCE_REVISION_HEADER) ?? '',
        ) ||
        !Number.isSafeInteger(
          Number(response.headers.get(USAGE_EXPORT_SOURCE_REVISION_HEADER)),
        ) ||
        (expected !== null &&
          response.headers.get(USAGE_EXPORT_SOURCE_REVISION_HEADER) !==
            expected)
      )
        throw new Error('Source authorization response is unsupported');
      return {
        body: undefined,
        sourceRevision: response.headers.get(
          USAGE_EXPORT_SOURCE_REVISION_HEADER,
        ),
      };
    }
    const body = await readBoundedRequestBody(response, maxBytes);
    if (body.status !== 'ok')
      throw new Error('Source response exceeds byte limit or is invalid');
    return {
      body: JSON.parse(body.body) as unknown,
      sourceRevision: response.headers.get(USAGE_EXPORT_SOURCE_REVISION_HEADER),
    };
  };
  await input.assertLocalCurrent();
  const handshake = parsePublicStationHandshake(
    (
      await receive(
        `${input.origin}${PUBLIC_STATION_HANDSHAKE_PATH}`,
        {},
        65536,
      )
    ).body,
  );
  if (handshake?.environmentId !== input.stationId)
    throw new Error('Source Station identity changed');
  await input.assertLocalCurrent();
  const headers = {
    Authorization: `Bearer ${input.credential}`,
    'x-station-analytics-proof': Buffer.from(
      JSON.stringify(input.proof),
    ).toString('base64url'),
    [CLIENT_PROTOCOL_HEADER]: String(STATION_COMPAT_PROTOCOL_VERSION),
  };
  const path = `${input.origin}/api/analytics/source-grant-export/${input.approvalId}`;
  return { receive, headers, path };
}
export async function readRecipientSourcePage(
  input: SourceReadInput & {
    query: z.infer<typeof recipientSourceReadInput>;
  },
) {
  const { receive, headers, path } = await connectSource(input);
  const query = recipientSourceReadInput.parse(input.query);
  const params = new URLSearchParams({
    from: query.from,
    to: query.to,
    pageSize: String(query.pageSize ?? 100),
  });
  if (query.cursor) params.set('cursor', query.cursor);
  const received = await receive(
    `${path}?${params}`,
    { headers },
    2 * 1024 * 1024,
  );
  const sourceRevision = received.sourceRevision;
  if (
    sourceRevision === null ||
    !/^(0|[1-9][0-9]*)$/.test(sourceRevision) ||
    !Number.isSafeInteger(Number(sourceRevision))
  )
    throw new Error('Source snapshot response is unsupported');
  const body = z
    .object({
      success: z.literal(true),
      data: z.unknown(),
      grant: grantEcho(input),
    })
    .strict()
    .parse(received.body);
  const page = parseUsageExportPage(body.data, {
    ...query,
    scope: input.scope,
    expectedStationId: input.stationId,
    ...(input.operationalConsent
      ? { operationalConsent: input.operationalConsent }
      : {}),
  });
  const assertCurrent = async () => {
    await input.assertLocalCurrent();
    // A successful transferred page is historical evidence, not continuing source permission.
    await receive(
      path,
      {
        method: 'HEAD',
        headers: {
          ...headers,
          [USAGE_EXPORT_SOURCE_REVISION_HEADER]: sourceRevision,
        },
      },
      0,
    );
    if (input.assertSyncLocalCurrent) input.assertSyncLocalCurrent();
    else await input.assertLocalCurrent();
  };
  await assertCurrent();
  return {
    page,
    sourceRevision: Number(sourceRevision),
    assertCurrent: Object.assign(assertCurrent, {
      assertLocalCurrent: input.assertSyncLocalCurrent,
    }),
  };
}

/** Append-only replay keeps its captured head; later mutations do not invalidate earlier withdrawals. */
export async function readRecipientSourceInvalidations(
  input: SourceReadInput & {
    checkpoint: PrivateUsageInvalidationCheckpoint;
  },
) {
  const { receive, headers, path } = await connectSource(input);
  const cp = input.checkpoint;
  const params = new URLSearchParams({
    mode: 'invalidations',
    pageSize: '100',
  });
  if (cp.nextCursor) params.set('cursor', cp.nextCursor);
  else {
    params.set('after', String(cp.after));
    params.set('streamEpoch', cp.streamEpoch);
  }
  const received = await receive(
    `${path}?${params}`,
    { headers },
    2 * 1024 * 1024,
  );
  const body = z
    .object({
      success: z.literal(true),
      data: z.unknown(),
      grant: grantEcho(input),
    })
    .strict()
    .parse(received.body);
  const page = parseUsageInvalidationPage(body.data, {
    stationId: input.stationId,
    scope: input.scope,
    streamEpoch: cp.streamEpoch,
    after: cp.after,
    ...(cp.nextCursor ? { highWater: cp.highWater } : {}),
  });
  if (received.sourceRevision !== String(page.highWater))
    throw new Error('Source replay response is unsupported');
  const assertCurrent = async () => {
    await input.assertLocalCurrent();
    const current = await receive(path, { method: 'HEAD', headers }, 0);
    if (Number(current.sourceRevision) < page.highWater)
      throw new Error('Source replay regressed');
    if (input.assertSyncLocalCurrent) input.assertSyncLocalCurrent();
    else await input.assertLocalCurrent();
  };
  await assertCurrent();
  return {
    page,
    assertCurrent: Object.assign(assertCurrent, {
      assertLocalCurrent: input.assertSyncLocalCurrent,
    }),
  };
}

export async function captureRecipientSourceAuthority(
  input: SourceReadInput,
  minimumRevision: number,
) {
  const { receive, headers, path } = await connectSource(input);
  return Object.assign(
    async () => {
      await input.assertLocalCurrent();
      const current = await receive(path, { method: 'HEAD', headers }, 0);
      if (Number(current.sourceRevision) < minimumRevision)
        throw new Error('Source replay regressed');
      if (input.assertSyncLocalCurrent) input.assertSyncLocalCurrent();
      else await input.assertLocalCurrent();
    },
    { assertLocalCurrent: input.assertSyncLocalCurrent },
  );
}
