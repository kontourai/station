import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import { api, jsonToolResult } from './station-control-shared.js';

export function registerStorageTools(registry: StationControlToolRegistry) {
  registry.tool(
    'storage_report',
    'Report Station database sizes, growth and largest Sessions.',
    {},
    async () => {
      try {
        const response = await api('/api/diagnostics/storage');
        return jsonToolResult(
          response ?? {
            success: false,
            error: 'Database storage is unavailable.',
          },
        );
      } catch {
        return jsonToolResult({
          success: false,
          error: 'Database storage is unavailable on this Station.',
        });
      }
    },
  );
}
