// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

let restoreStartupStyles: typeof import('../lib/startup-styles').restoreStartupStyles;

const HERE = { cssRules: [{}] };
/** What a link holds whose stylesheet did not arrive, browser by browser. */
const FAILED = {
  'no sheet (WebKit)': null,
  'an empty one (Chromium, an answer without the file)': { cssRules: [] },
  'one it refuses to show (Chromium, a cut connection)': {
    get cssRules() {
      throw new DOMException('Cannot access rules', 'SecurityError');
    },
  },
};

function startLink(href: string, sheet: object | null) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.setAttribute('href', href);
  Object.defineProperty(link, 'sheet', { value: sheet, configurable: true });
  document.head.append(link);
  return link;
}
const links = () => [
  ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
];
const page = (build: string) =>
  new Response(
    `<div class="station-startup"></div><script type="module" crossorigin src="/assets/index-${build}.js"></script>`,
    { headers: { 'content-type': 'text/html' } },
  );
const notThere = async () => new Response('', { status: 404 });

/** What Station's address says by itself, and what it says for a stylesheet. */
let entry: () => Promise<Response>;
let file: () => Promise<Response>;

describe("the document's own stylesheets", () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ restoreStartupStyles } = await import('../lib/startup-styles'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const script = document.createElement('script');
    script.type = 'module';
    script.src = '/assets/index-mine.js';
    document.head.append(script);
    entry = async () => page('mine');
    file = async () => new Response('.a {}');
    vi.stubGlobal('fetch', (address: string) =>
      new URL(address).pathname === '/' ? entry() : file(),
    );
  });
  afterEach(() => {
    document.head.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The browser's word for each link that asks for it, until all is said. */
  async function answered(word: 'load' | 'error', asked: Promise<unknown>) {
    let over = false;
    const end = () => {
      over = true;
    };
    asked.then(end, end);
    while (!over) {
      for (const link of links())
        if (!link.sheet) link.dispatchEvent(new Event(word));
      await vi.advanceTimersByTimeAsync(100);
    }
    return asked;
  }

  test('nothing is asked for when all of them are here', async () => {
    const link = startLink('/assets/index-a.css', HERE);
    await restoreStartupStyles();
    expect(links()).toEqual([link]);
  });

  test('a colour theme that did not arrive holds up no start', async () => {
    const theme = startLink('/color-themes/nord.css', null);
    theme.id = 'station-color-theme';
    await expect(restoreStartupStyles()).resolves.toEqual([]);
    expect(links()).toEqual([theme]);
  });

  test.each(Object.entries(FAILED))(
    'one that left %s is asked for again',
    async (_what, sheet) => {
      const link = startLink('/assets/index-a.css', sheet);
      await answered('load', restoreStartupStyles());
      expect(links()).toHaveLength(1);
      expect(links()[0]).not.toBe(link);
    },
  );

  test("what the build did not put there is nobody's condition", async () => {
    const others = [
      startLink('/color-themes/nord.css', null),
      startLink(
        'https://fonts.example/all.css',
        FAILED['one it refuses to show (Chromium, a cut connection)'],
      ),
    ];
    const print = startLink('/assets/print.css', null);
    print.media = 'print';
    await expect(restoreStartupStyles()).resolves.toEqual([]);
    expect(links()).toEqual([...others, print]);
  });

  test('one whose answer nobody announces holds up no start for ever', async () => {
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
    const link = startLink('/assets/index-a.css', null);
    const asked = restoreStartupStyles();
    await vi.advanceTimersByTimeAsync(10_000);
    // It is asked for anew then.
    expect(links()).not.toContain(link);
    links()[0]!.dispatchEvent(new Event('load'));
    await asked;
    vi.restoreAllMocks();
  });

  test('one that is still on its way is waited for, and not asked for twice', async () => {
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
    const link = startLink('/assets/index-a.css', null);
    let here = false;
    const asked = restoreStartupStyles().then(() => {
      here = true;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(here).toBe(false);
    Object.defineProperty(link, 'sheet', { value: HERE });
    link.dispatchEvent(new Event('load'));
    await asked;
    expect(links()).toEqual([link]);
    vi.restoreAllMocks();
  });

  test('one that was lost comes back to its own place', async () => {
    startLink('/assets/index-a.css', null);
    startLink('/assets/later.css', HERE);
    file = async () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(
      answered('error', restoreStartupStyles()),
    ).rejects.toMatchObject({ lost: true });

    file = async () => new Response('.a {}');
    await answered('load', restoreStartupStyles());
    expect(links().map((link) => link.getAttribute('href'))).toEqual([
      new URL('/assets/index-a.css', location.href).href,
      '/assets/later.css',
    ]);
  });

  test.each([
    ['an update took', 'gone', async () => page('new')],
    ['somebody else answers for', 'refused', async () => page('mine')],
  ] as const)('one that %s says so', async (_who, mark, station) => {
    startLink('/assets/index-a.css', null);
    file = notThere;
    entry = station;
    await expect(
      answered('error', restoreStartupStyles()),
    ).rejects.toMatchObject({ [mark]: true });
  });
});
