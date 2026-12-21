import { expect, type Page } from '@playwright/test';

// Either read may supply the reset dialog. Preserve the rest of the real
// Station response and stage one saved setting without changing the server.
export async function stageStoredInstruction(page: Page) {
  const withStoredInstruction = (envelope: {
    data: Record<string, unknown>;
    provenance: Record<string, unknown>;
  }) => ({
    ...envelope,
    data: { ...envelope.data, systemPrompt: 'A saved Station instruction' },
    provenance: {
      ...envelope.provenance,
      systemPrompt: { source: 'file', scope: 'defaults' },
    },
  });
  await page.route(/\/config\/app$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.fulfill({
      response,
      json: withStoredInstruction(await response.json()),
    });
  });
  await page.route(
    (url) => url.pathname === '/api/boot',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const envelope = await response.json();
      const config = envelope.sections.config;
      if (!config?.data?.success) return route.fulfill({ response });
      await route.fulfill({
        response,
        json: {
          ...envelope,
          sections: {
            ...envelope.sections,
            config: { ...config, data: withStoredInstruction(config.data) },
          },
        },
      });
    },
  );
}
