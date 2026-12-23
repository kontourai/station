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

/** Waits until a reload would restore this browser's last provenance read. */
export async function waitForSavedProvenance(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const name = 'station-query-cache';
        const databases = await indexedDB.databases();
        if (!databases.some((database) => database.name === name)) return false;
        return new Promise<boolean>((resolve, reject) => {
          const open = indexedDB.open(name);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const read = open.result
              .transaction('cache')
              .objectStore('cache')
              .getAll();
            read.onerror = () => reject(read.error);
            read.onsuccess = () => {
              open.result.close();
              resolve(
                read.result.some((snapshot) =>
                  String(snapshot).includes('["config","provenance",null]'),
                ),
              );
            };
          };
        });
      }),
    )
    .toBe(true);
}
