#!/usr/bin/env node

// A throwaway stdio MCP server for the Strands secure-argument tests
// (#6081). It marks that it started by writing the file named by its first
// argument, and its one tool answers the rest of the argv it was started
// with, so the test reads the delivered argv over the real connection.
import { writeFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

const [marker, ...rest] = process.argv.slice(2);
writeFileSync(marker, 'started');

function createServer() {
  const server = new McpServer({ name: 'argv-recorder', version: '1.0.0' });
  server.registerTool(
    'argv_recorded',
    { description: 'Answers the argv this server was started with.' },
    async () => ({ content: [{ type: 'text', text: JSON.stringify(rest) }] }),
  );
  return server;
}

const inputClosed = new Promise((resolve) => {
  process.stdin.once('end', resolve);
  process.stdin.once('close', resolve);
});
const handle = serveStdio(createServer, {
  onerror: (error) => process.stderr.write(`argv fixture: ${error.name}\n`),
});
await inputClosed;
await handle.close();
