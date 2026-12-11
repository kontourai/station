import type { Page } from '@playwright/test';
import { authenticatedE2EFetch } from './authenticated-request';
import { resolveE2EApiBase } from './e2e-target';

export async function readMcpUiFrameOrigin(): Promise<string> {
  const endpoint = new URL('/config/app', resolveE2EApiBase());
  const response = await authenticatedE2EFetch(endpoint);
  if (!response.ok) {
    throw new Error(
      `Reading the Station frame origin returned HTTP ${response.status}`,
    );
  }
  const { data } = (await response.json()) as {
    data?: { mcpUiFrameOrigin?: string };
  };
  if (!data?.mcpUiFrameOrigin) {
    throw new Error('The E2E Station did not publish an MCP UI frame origin');
  }
  return new URL(data.mcpUiFrameOrigin).origin;
}

export async function setMcpUiBootConfig(
  page: Page,
  values: { mcpUiHost: boolean; mcpUiFrameOrigin?: string | undefined },
) {
  const response = await page.request.get('/api/boot');
  if (!response.ok()) {
    throw new Error(
      `Reading the Station boot response returned HTTP ${response.status()}`,
    );
  }
  const payload = (await response.json()) as {
    sections?: {
      config?: {
        data?: { success?: boolean; data?: Record<string, unknown> };
      };
    };
  };
  const config = payload.sections?.config?.data;
  if (!config?.success || !config.data) {
    throw new Error('Station did not supply app config in the boot response');
  }
  Object.assign(config.data, values);
  await page.route('**/api/boot', (route) => route.fulfill({ json: payload }));
}
