/**
 * The station-control browser tools (#90 #122/#123), as a model calls them:
 * every tool resolves the verified caller first and refuses, with a typed
 * reason and WITHOUT calling Station, when the caller cannot drive a browser;
 * a caller that passes reaches Station's browser-agent route carrying only
 * its credential, never an identity in the body.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createStationBrowserMcpServer } from '../station-browser-mcp-server.js';
import { registerBrowserTools } from '../station-control-browser-tools.js';
import { StationControlToolRegistry } from '../station-control-mcp-server.js';
import {
  STATION_CONTROL_CALLER_TOKEN_HEADER,
  type StationControlCaller,
  stationControlCallerPrincipal,
  withStationControlCallerContext,
} from '../station-control-shared.js';

process.env.STATION_API_BASE = 'http://browser-tools.test';

type Callback = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text?: string; data?: string }>;
}>;

function tools(): Map<string, { description: string; callback: Callback }> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerBrowserTools(new StationControlToolRegistry(server));
  const registered = (server as unknown as Record<string, unknown>)
    ._registeredTools as Record<
    string,
    { description?: string; handler?: Callback; callback?: Callback }
  >;
  return new Map(
    Object.entries(registered).map(([name, tool]) => [
      name,
      {
        description: tool.description ?? '',
        callback: (tool.handler ?? tool.callback)!,
      },
    ]),
  );
}

const good: StationControlCaller = {
  sessionId: 'agent-session',
  assurance: 'bound',
  principal: stationControlCallerPrincipal(
    'human:local:operator',
    'session-owner',
  ),
  localProjectId: 'alpha',
  projectIdSource: 'session-record',
};

function run(
  caller: StationControlCaller | null,
  name: string,
  args: Record<string, unknown>,
) {
  const tool = tools().get(name);
  if (!tool) throw new Error(`no tool ${name}`);
  return withStationControlCallerContext(
    { token: 'caller-token', resolve: () => caller },
    () => tool.callback(args),
  );
}

const parse = (result: Awaited<ReturnType<Callback>>) =>
  JSON.parse(result.content[0]!.text!) as Record<string, unknown>;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('station-control browser tools', () => {
  // The registered name set is pinned on the real server in
  // station-browser-mcp-server.test.ts; this file owns description length.
  test('every browser tool description stays concise', () => {
    const registered = tools();
    expect(registered.size).toBeGreaterThan(0);
    for (const [name, tool] of registered)
      expect(tool.description.length, name).toBeLessThan(260);
  });

  test.each([
    ['no caller', null, 'caller-required'],
    [
      'a bearer-exposed credential',
      { ...good, assurance: 'bearer-exposed' as const },
      'caller-not-bound',
    ],
    [
      // No derivation produces one today; the consumer must still refuse a
      // principal not marked eligible rather than assume every one is.
      'a principal not eligible to elevate',
      {
        ...good,
        principal: Object.freeze({
          ...stationControlCallerPrincipal(
            'human:local:operator',
            'session-owner',
          ),
          elevationEligible: false,
        }),
      },
      'principal-unverified',
    ],
    [
      'a slug-lookup Project id',
      { ...good, projectIdSource: 'slug-lookup' as const },
      'project-unverified',
    ],
  ])(
    '%s is refused (%s) without calling Station',
    async (_label, caller, code) => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      const result = parse(
        await run(caller, 'browser_click', {
          browserSessionId: 'bs_x',
          x: 1,
          y: 1,
        }),
      );
      expect(result).toMatchObject({ ok: false, code });
      expect(String(result.message)).toMatch(
        /^Browser tools need a verified agent session/,
      );
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  test('a verified caller reaches the route with its credential, and no identity in the body', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, clicked: 'button "Go"' }), {
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const result = parse(
      await run(good, 'browser_click', { browserSessionId: 'bs_x', ref: 'e3' }),
    );
    expect(result).toEqual({ ok: true, clicked: 'button "Go"' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://browser-tools.test/api/browser-agent/click');
    expect(
      (init.headers as Record<string, string>)[
        STATION_CONTROL_CALLER_TOKEN_HEADER
      ],
    ).toBe('caller-token');
    expect(JSON.parse(String(init.body))).toEqual({
      browserSessionId: 'bs_x',
      target: { ref: 'e3' },
    });
  });

  test('recording forwards only its selector and bounds for a bound caller', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, walkthroughId: 'clip' })),
    );
    vi.stubGlobal('fetch', fetch);
    expect(
      parse(
        await run(good, 'browser_record_to_task', {
          browserSessionId: 'bs_x',
          durationMs: 500,
          maxBytes: 1024,
          label: 'Clip',
        }),
      ),
    ).toEqual({ ok: true, walkthroughId: 'clip' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'http://browser-tools.test/api/browser-agent/record-to-task',
    );
    expect(JSON.parse(String(init.body))).toEqual({
      browserSessionId: 'bs_x',
      durationMs: 500,
      maxBytes: 1024,
      label: 'Clip',
    });
    expect(
      parse(
        await run(
          { ...good, assurance: 'bearer-exposed' },
          'browser_record_to_task',
          { durationMs: 500 },
        ),
      ),
    ).toMatchObject({ ok: false, code: 'caller-not-bound' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('MCP cancellation aborts the in-flight recording request', async () => {
    const server = createStationBrowserMcpServer();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const bridge: Parameters<typeof server.connect>[0] = {
      start: () => serverSide.start(),
      close: () => serverSide.close(),
      send: (message: unknown) =>
        serverSide.send(JSONRPCMessageSchema.parse(message)),
    };
    serverSide.onmessage = (message, extra) =>
      bridge.onmessage?.(message, extra);
    await server.connect(bridge);
    const client = new Client({ name: 'recording-cancellation', version: '1' });
    await client.connect(clientSide);
    let started!: () => void;
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    let requestAborted = false;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        started();
        return new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener(
            'abort',
            () => {
              requestAborted = true;
              reject(init.signal!.reason);
            },
            { once: true },
          );
        });
      }),
    );
    const controller = new AbortController();
    try {
      const call = withStationControlCallerContext(
        { token: 'caller-token', resolve: () => good },
        () =>
          client.callTool(
            { name: 'browser_record_to_task', arguments: { durationMs: 700 } },
            undefined,
            { signal: controller.signal },
          ),
      );
      await requested;
      controller.abort();
      await expect(call).rejects.toThrow();
      await vi.waitFor(() => expect(requestAborted).toBe(true));
    } finally {
      controller.abort();
      await client.close();
      await server.close();
    }
  });

  test.each(['browser_snapshot', 'browser_capture_to_task'])(
    '%s returns the screenshot as image content',
    async (tool) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                ok: true,
                snapshot: '- button "Go" [ref=e1]',
                screenshot: {
                  mimeType: 'image/jpeg',
                  data: 'AAAA',
                  width: 800,
                  height: 600,
                },
              }),
            ),
        ),
      );
      const result = await run(good, tool, {
        browserSessionId: 'bs_x',
        ...(tool === 'browser_snapshot'
          ? { screenshot: true }
          : { label: 'After fix' }),
      });
      const [url, init] = vi.mocked(fetch).mock.calls[0]!;
      expect(String(url)).toBe(
        `http://browser-tools.test/api/browser-agent/${tool === 'browser_snapshot' ? 'snapshot' : 'capture-to-task'}`,
      );
      expect(JSON.parse(String(init?.body))).toEqual(
        tool === 'browser_snapshot'
          ? { browserSessionId: 'bs_x', screenshot: true }
          : { browserSessionId: 'bs_x', label: 'After fix' },
      );
      expect(result.content[1]).toEqual({
        type: 'image',
        data: 'AAAA',
        mimeType: 'image/jpeg',
      });
      expect(JSON.parse(result.content[0]!.text!)).toMatchObject({
        snapshot: '- button "Go" [ref=e1]',
        screenshot: { mimeType: 'image/jpeg', width: 800 },
      });
      expect(result.content[0]!.text).not.toContain('AAAA');
    },
  );

  test('a Station without the browser route (hosted) says the browser is unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('404 Not Found', { status: 404 })),
    );
    const result = parse(await run(good, 'browser_status', {}));
    expect(result).toMatchObject({ ok: false, code: 'unavailable' });
  });
});

test.each([
  ['browser_hover', { ref: 'e1' }, 'hover', { target: { ref: 'e1' } }],
  [
    'browser_drag',
    { source: { x: 1, y: 2 }, target: { locator: '#end' } },
    'drag',
    { source: { x: 1, y: 2 }, target: { locator: '#end' } },
  ],
  [
    'browser_select',
    { ref: 'e2', label: 'Blue' },
    'select',
    { target: { ref: 'e2' }, label: 'Blue' },
  ],
  [
    'browser_color_scheme',
    { scheme: 'dark' },
    'color-scheme',
    { scheme: 'dark' },
  ],
])(
  '%s forwards its bounded action to the authenticated browser route',
  async (name, args, operation, body) => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetch);
    expect(
      parse(await run(good, name, { browserSessionId: 'bs_x', ...args })),
    ).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `http://browser-tools.test/api/browser-agent/${operation}`,
    );
    expect(JSON.parse(String(init.body))).toEqual({
      browserSessionId: 'bs_x',
      ...body,
    });
  },
);

test('browser_resize takes a preset, a width and height, or fit, and only one of them', async () => {
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fetch);
  const sent = async (args: Record<string, unknown>) => {
    fetch.mockClear();
    const result = parse(
      await run(good, 'browser_resize', { browserSessionId: 'bs_1', ...args }),
    );
    const call = fetch.mock.calls[0] as unknown as
      | [string, RequestInit]
      | undefined;
    return call ? JSON.parse(String(call[1].body)) : result.code;
  };
  expect(await sent({ width: 768, height: 1024 })).toEqual({
    browserSessionId: 'bs_1',
    viewport: { width: 768, height: 1024, deviceScaleFactor: 1 },
  });
  expect(await sent({ width: 390, height: 844, mobile: true })).toMatchObject({
    viewport: { width: 390, height: 844, mobile: true },
  });
  expect(await sent({ preset: 'fit' })).toEqual({
    browserSessionId: 'bs_1',
    fit: true,
  });
  for (const args of [
    {},
    { width: 768 },
    { height: 1024 },
    { preset: 'fit', width: 768, height: 1024 },
    { preset: 'phone', width: 768 },
  ])
    expect(await sent(args), JSON.stringify(args)).toBe('invalid-request');
});
