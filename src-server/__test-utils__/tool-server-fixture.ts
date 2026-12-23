import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach } from 'vitest';

export interface ToolServerFixture {
  endpoint: string;
  /** Connections begun, answered or not. */
  starts(): number;
  /** `tools/call` requests answered. */
  calls(): number;
  /** Take requests and answer none of them. */
  silence(): void;
  /** Answer from now on, beginning with whatever is still waiting. */
  answer(): void;
  setTools(names: string[]): void;
}

/** A real MCP server over HTTP that can also accept requests and say nothing. */
export function toolServerFixtures(): (options?: {
  silent?: boolean;
  tools?: string[];
}) => Promise<ToolServerFixture> {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });
  return async ({ silent = false, tools = ['echo'] } = {}) => {
    let answering = !silent;
    let names = tools;
    let starts = 0;
    let calls = 0;
    const held: Array<() => void> = [];
    const reply = (id: unknown, method: string, response: ServerResponse) => {
      if (response.destroyed) return;
      if (id === undefined) {
        response.writeHead(202).end();
        return;
      }
      if (method === 'tools/call') calls += 1;
      const result =
        method === 'initialize'
          ? {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'fixture', version: '1' },
            }
          : method === 'tools/list'
            ? {
                tools: names.map((name) => ({
                  name,
                  description: name,
                  inputSchema: { type: 'object', properties: {} },
                })),
              }
            : method === 'tools/call'
              ? { content: [{ type: 'text', text: 'done' }] }
              : undefined;
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          ...(result
            ? { result }
            : { error: { code: -32601, message: 'Method not found' } }),
        }),
      );
    };
    const server = createServer(async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const { id, method } = JSON.parse(Buffer.concat(chunks).toString());
      // The client's first request; an older server is then asked again.
      if (method === 'server/discover') starts += 1;
      if (answering) reply(id, method, response);
      else held.push(() => reply(id, method, response));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    closers.push(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    return {
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
      starts: () => starts,
      calls: () => calls,
      silence: () => {
        answering = false;
      },
      answer: () => {
        answering = true;
        for (const release of held.splice(0)) release();
      },
      setTools: (next) => {
        names = next;
      },
    };
  };
}
