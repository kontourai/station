import { dirname, resolve } from 'node:path';
import {
  type Browser,
  chromium,
  type LaunchOptions,
  type Page,
} from '@playwright/test';
import { build, type Plugin } from 'esbuild';

const ROOT = resolve(import.meta.dirname, '../../..');

/** Let Playwright finish finite animations and suspend infinite ones during capture. */
export function captureSettledScreenshot(page: Page, path: string) {
  return page.screenshot({ path, animations: 'disabled' });
}

export const fixtureRequestScope: Plugin = {
  name: 'fixture-request-scope',
  setup(builder) {
    builder.onResolve({ filter: /ApiBaseContext$/ }, async (args) => {
      if (args.pluginData?.real) return;
      const real = await builder.resolve(args.path, {
        resolveDir: args.resolveDir,
        kind: args.kind,
        pluginData: { real: true },
      });
      return { path: real.path, namespace: 'paired-scope' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'paired-scope' }, (args) => ({
      contents: `export * from ${JSON.stringify(args.path)}; export const useHostRequestAuthorityScope = () => window.scope;`,
      loader: 'tsx',
      resolveDir: dirname(args.path),
    }));
  },
};

/** Mount production React owners in a browser without the app's API startup. */
export async function scrollBrowserFixture(
  contents: string,
  plugins: Plugin[] = [],
  /** Page options for a geometry that needs them (a coarse-pointer phone). */
  pageOptions: Parameters<Browser['newPage']>[0] = {},
  beforeNavigate?: (page: Page) => Promise<void>,
  {
    browserType = chromium,
    ...launchOptions
  }: LaunchOptions & {
    browserType?: typeof chromium;
  } = {},
) {
  const result = await build({
    stdin: { contents, loader: 'tsx', resolveDir: ROOT },
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    write: false,
    outdir: '/virtual',
    loader: { '.png': 'dataurl', '.svg': 'dataurl' },
    alias: {
      '@shared': resolve(ROOT, 'src-shared'),
      '@': resolve(ROOT, 'src-ui/src'),
    },
    define: {
      'process.env.NODE_ENV': '"development"',
      'import.meta.env': '{"MODE":"test"}',
    },
    plugins: [
      {
        name: 'public-icons',
        setup(builder) {
          builder.onResolve(
            {
              filter:
                /^\/(?:favicon(?:-dev|-nightly)?\.png|provider-icons\/[a-zA-Z0-9_-]+\.svg)$/,
            },
            ({ path }) => ({
              path: resolve(ROOT, 'src-ui/public', path.slice(1)),
            }),
          );
        },
      },
      {
        name: 'workspace-connect-source',
        setup(builder) {
          builder.onResolve(
            { filter: /^@kontourai\/station-connect$/ },
            () => ({
              path: resolve(ROOT, 'packages/connect/src/index.ts'),
            }),
          );
        },
      },
      ...plugins,
    ],
  });
  const javascript = result.outputFiles.find((file) =>
    file.path.endsWith('.js'),
  )!.text;
  const css =
    result.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? '';
  const browser: Browser = await browserType.launch(launchOptions);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    ...pageOptions,
  });
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Opt in to a secure context for browser APIs such as Web Crypto.
  // Keep both origins local to intercepted fixture requests.
  const origin =
    pageOptions.baseURL === 'https://station.test'
      ? pageOptions.baseURL
      : 'http://station.test';
  await page.route(`${origin}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        // A device-width layout viewport: without it a mobile page lays out
        // at Chromium's 980px fallback (#4810 gallery delta 2).
        body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/fixture.js"></script>',
      });
    if (path === '/fixture.js')
      return route.fulfill({
        contentType: 'text/javascript',
        body: javascript,
      });
    return route.abort();
  });
  await beforeNavigate?.(page);
  await page.goto(`${origin}/`);
  if (css) await page.addStyleTag({ content: css });
  return { browser, page, errors };
}

export async function serveStationFonts(page: Page) {
  for (const path of [
    'src-ui/public/fonts/dm-sans-latin.woff2',
    'src-ui/public/fonts/jetbrains-mono-latin.woff2',
    'node_modules/@kontourai/ui/tokens/fonts/hanken-grotesk-latin.woff2',
  ]) {
    await page.route(`**/fonts/${path.split('/').pop()}`, (route) =>
      route.fulfill({ path: resolve(path), contentType: 'font/woff2' }),
    );
  }
}

/** Call after installing the CSS. Waiting for fonts.ready alone accepts fallback text. */
export async function loadStationFonts(page: Page) {
  await page.evaluate(async () => {
    for (const [family, size] of [
      ['DM Sans', '400 13px'],
      ['JetBrains Mono', '400 13px'],
    ] as const) {
      const faces = await document.fonts.load(`${size} "${family}"`, 'Task');
      if (
        !faces.some(
          (face) =>
            face.status === 'loaded' &&
            face.family.replaceAll('"', '') === family,
        )
      )
        throw new Error(`Missing Station font: ${family}`);
    }
    await document.fonts.ready;
  });
}
