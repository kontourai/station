/**
 * The approval policy of the built-in `station-browser` server (#90 D14,
 * N2), in a module with no runtime tool dependencies so the tool-approval gate can read
 * it without loading the tools.
 */

import { STATION_BROWSER_MCP_SERVER_ID } from '@kontourai/station-contracts/tool-rule-support';

export { STATION_BROWSER_MCP_SERVER_ID };

/**
 * #5997, #6087: whether an Agent's `tools.mcpServers` entry names the
 * built-in browser: the id is `station-browser` and the tool catalog holds
 * no integration under it. A catalog integration reusing the id (stored
 * before the id was reserved) is a tool server like any other.
 */
export function namesBuiltinBrowser(id: string, catalogued: boolean): boolean {
  return id === STATION_BROWSER_MCP_SERVER_ID && !catalogued;
}

/**
 * #6087: the built-in's id is reserved in the integration store. Station
 * never writes it there (the browser is delivered in-process), so a catalog
 * integration under it could only shadow the built-in's name. Throws for a
 * write that would create or change one; deleting one stays possible.
 */
export function assertIntegrationIdNotReserved(id: string): void {
  if (id === STATION_BROWSER_MCP_SERVER_ID)
    throw new Error(
      `Integration id '${STATION_BROWSER_MCP_SERVER_ID}' is reserved for Station's built-in browser tools. Choose another id.`,
    );
}

/**
 * #5997: whether an Agent's `tools.mcpServers` entry is the built-in browser
 * the tool loader set aside. The loader records a connection status for
 * every entry it tries to load, a catalog integration reusing this id
 * included; it records none for the built-in, which the engines that get it
 * receive in-process. Health reports skip such an entry instead of calling
 * it disconnected.
 */
export function isUnloadedBuiltinBrowserEntry(
  id: string,
  status: unknown,
): boolean {
  return namesBuiltinBrowser(id, status !== undefined);
}

/** Names served by the separate Browser MCP server, also used by parity checks. */
export const STATION_BROWSER_TOOL_NAMES = [
  'browser_capture_to_task',
  'browser_click',
  'browser_close',
  'browser_color_scheme',
  'browser_drag',
  'browser_evaluate',
  'browser_hover',
  'browser_navigate',
  'browser_network',
  'browser_open',
  'browser_press',
  'browser_record_to_task',
  'browser_resize',
  'browser_scroll',
  'browser_select',
  'browser_snapshot',
  'browser_status',
  'browser_type',
  'browser_wait_for',
] as const;

/** Hard ceilings for a Task-bound Browser recording. */
export const BROWSER_RECORD_MAX_DURATION_MS = 30_000;
export const BROWSER_RECORD_MAX_ENCODED_BYTES = 16 * 1024 * 1024;

/**
 * Tool sensitivity. Only `browser_status` is a read of Station's own
 * records. Every other tool reads or drives a logged-in page —
 * `browser_snapshot` and `browser_wait_for` included, since what they return
 * is the page's content — so all of them are `sensitive`: a wildcard or
 * `station-*` auto-approve pattern never covers them; only a pattern that
 * names `station-browser` itself does (`tool-approval.ts`).
 */
const STATION_BROWSER_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'browser_status',
]);

export function classifyStationBrowserTool(
  toolName: string,
): 'read-only' | 'sensitive' {
  return STATION_BROWSER_READ_ONLY_TOOLS.has(toolName)
    ? 'read-only'
    : 'sensitive';
}
