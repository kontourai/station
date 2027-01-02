import { type Browser, chromium, type Page } from '@playwright/test';

// Remote pilot browsers receive only the isolated UI origin through Playwright.
// Never forward all loopback ports or send operator state to a guest.
export async function openGuestPages(local: Browser, uiPort: number) {
  const commenter = process.env.STATION_COMMENTER_BROWSER_WS;
  const viewer = process.env.STATION_VIEWER_BROWSER_WS;
  const remote: Browser[] = [];
  const pages: Page[] = [];
  const close = async () => {
    try {
      await Promise.all(pages.map((page) => page.close()));
    } finally {
      await Promise.all(remote.map((browser) => browser.close()));
    }
  };
  if (commenter !== undefined || viewer !== undefined) {
    if (!commenter || !viewer || commenter === viewer)
      throw new Error('Provide a distinct Playwright server for each guest.');
  }
  const connect = async (endpoint: string) => {
    if (!/^ws:\/\/127\.0\.0\.1:\d{1,5}\/[a-zA-Z0-9_-]+$/.test(endpoint))
      throw new Error('Guest browser connections require loopback forwarding.');
    const browser = await chromium.connect(endpoint, {
      exposeNetwork: `127.0.0.1:${uiPort}`,
      timeout: 15_000,
    });
    remote.push(browser);
    return browser;
  };
  try {
    const commenterBrowser = commenter ? await connect(commenter) : local;
    const viewerBrowser = viewer ? await connect(viewer) : local;
    const guest = await commenterBrowser.newPage({
      colorScheme: 'dark',
      storageState: { cookies: [], origins: [] },
      viewport: { width: 1440, height: 900 },
    });
    pages.push(guest);
    const reader = await viewerBrowser.newPage({
      hasTouch: true,
      storageState: { cookies: [], origins: [] },
      viewport: { width: 390, height: 844 },
    });
    pages.push(reader);
    return { guest, viewer: reader, close };
  } catch (error) {
    await close();
    throw error;
  }
}
