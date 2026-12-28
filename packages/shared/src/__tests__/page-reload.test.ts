// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { pageReloads } from '../page-reload';

const MINUTE = 60_000;
const load = vi.fn();
const answer = vi.fn();
let storage: Pick<Storage, 'getItem' | 'setItem'>;
let visit: string;
let listeners: [EventTarget, string, EventListener, boolean | undefined][];

/** The next document of the same tab, with its own memory. */
function nextPage() {
  const heard = (target: EventTarget) => ({
    addEventListener(type: string, listener: any, capture?: boolean) {
      listeners.push([target, type, listener, capture]);
      target.addEventListener(type, listener, capture);
    },
    removeEventListener: target.removeEventListener.bind(target),
  });
  return pageReloads({
    ...heard(window),
    document: {
      ...heard(document),
      get visibilityState() {
        return document.visibilityState;
      },
    },
    location: { href: 'https://station.test/account', reload: load },
    performance: { getEntriesByType: () => [{ type: visit }] },
    sessionStorage: storage as Storage,
    localStorage,
    dispatchEvent: window.dispatchEvent.bind(window),
  });
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const field = (html: string) => {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLInputElement;
};
const type = (into: HTMLElement, text: string) => {
  if (into instanceof HTMLInputElement || into instanceof HTMLTextAreaElement)
    into.value = text;
  else into.textContent = text;
  into.dispatchEvent(new Event('input', { bubbles: true }));
};

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  localStorage.clear();
  storage = sessionStorage;
  visit = 'navigate';
  listeners = [];
  load.mockClear();
  answer.mockReset().mockResolvedValue(new Response('page'));
  vi.stubGlobal('fetch', answer);
});
afterEach(() => {
  for (const [target, ...listener] of listeners)
    target.removeEventListener(...listener);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('how often a page loads itself anew', () => {
  test('three times in a run, however far apart, then only at a chance', async () => {
    // Far enough apart that a two-minute window would forget the first.
    for (let time = 0; time < 3; time += 1) {
      expect(await nextPage().reload()).toBe('reloading');
      await pass(41_000);
    }
    const page = nextPage();
    expect(await page.reload()).toBe('used-up');
    let due = false;
    void page.nextChance().then(() => {
      due = true;
    });
    await pass(9 * MINUTE);
    expect(due).toBe(false);
    await pass(MINUTE);
    expect(due).toBe(true);
    expect(await page.reload()).toBe('reloading');
    expect(load).toHaveBeenCalledTimes(4);
  });

  test.each([
    ['the network is back', () => window.dispatchEvent(new Event('online'))],
    [
      'the person is back',
      () => document.dispatchEvent(new Event('visibilitychange')),
    ],
  ])('once more when %s, and only once', async (_who, comesBack) => {
    for (let time = 0; time < 3; time += 1) await nextPage().reload();
    const page = nextPage();
    const chance = page.nextChance();
    comesBack();
    await chance;
    expect(await page.reload()).toBe('reloading');
    expect(await nextPage().reload()).toBe('used-up');
  });

  test('a hidden page rests until it is seen', async () => {
    const seen = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    let due = false;
    void nextPage()
      .nextChance()
      .then(() => {
        due = true;
      });
    await pass(20 * MINUTE);
    window.dispatchEvent(new Event('online'));
    await pass(0);
    expect(due).toBe(false);
    seen.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await pass(0);
    expect(due).toBe(true);
  });

  test('several missing files share one reload', async () => {
    const page = nextPage();
    expect(
      await Promise.all([page.reload(), page.reload(), page.reload()]),
    ).toEqual(['reloading', 'reloading', 'reloading']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['read', 'getItem'],
    ['written', 'setItem'],
  ] as const)(
    'storage that cannot be %s allows one, never a loop',
    async (_how, broken) => {
      storage = {
        getItem: () => null,
        setItem: () => {},
        [broken]: () => {
          throw new Error('blocked');
        },
      };
      expect(await nextPage().reload()).toBe('reloading');
      visit = 'reload';
      expect(await nextPage().reload()).toBe('used-up');
    },
  );
});

describe('the page itself', () => {
  test('is asked for as a browser does, on a deep link too', async () => {
    await nextPage().reload();
    const [address, asked] = answer.mock.calls[0]!;
    expect(address).toBe('https://station.test/account');
    expect(asked.headers).toEqual({ Accept: 'text/html' });
  });

  test.each([
    ['is not there', async () => new Response('', { status: 404 })],
    ['is not ready', async () => new Response('', { status: 503 })],
    [
      'does not come',
      async () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('that %s is no reason to lose this one', async (_what, reply) => {
    answer.mockImplementation(reply);
    expect(await nextPage().reload()).toBe('no-page');
    expect(load).not.toHaveBeenCalled();
    // And it costs none of the three.
    expect(sessionStorage.length).toBe(0);
  });

  test('is not waited for without end', async () => {
    answer.mockImplementation(
      (_address, { signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('late'))),
        ),
    );
    const asked = nextPage().reload();
    await pass(10_000);
    expect(await asked).toBe('no-page');
  });

  test('that leads to a sign-in elsewhere is an answer', async () => {
    answer.mockResolvedValue({ ok: false, type: 'opaqueredirect' });
    expect(await nextPage().reload()).toBe('reloading');
  });
});

describe('what somebody has begun', () => {
  test.each([
    ['a field', '<input type="text">'],
    ['a password field', '<input type="password">'],
    ['an editor', '<div contenteditable></div>'],
  ])('holds the reload while text stands in %s', async (_what, html) => {
    const page = nextPage();
    const box = field(html);
    type(box, 'https://my-station');
    expect(page.unsent()).toBe(true);
    expect(await page.reload()).toBe('held');
    // Sent, or taken back.
    type(box, '');
    expect(await page.reload()).toBe('reloading');
  });

  test.each([
    ['behind another tab', '<div hidden><textarea></textarea></div>'],
    [
      'in a closed dock',
      '<aside style="display:none" aria-hidden="true"><textarea></textarea></aside>',
    ],
    ['under a second dialog', '<div inert><textarea></textarea></div>'],
  ])(
    'that nobody can see just now, %s, holds the reload',
    async (_where, html) => {
      const page = nextPage();
      type(field(html).querySelector('textarea')!, 'half a sentence');
      expect(page.unsent()).toBe(true);
      expect(await page.reload()).toBe('held');
    },
  );

  test.each([
    ['as it is', (text: string) => text],
    [
      'inside a list of drafts',
      (text: string) => JSON.stringify({ a: { text } }),
    ],
  ])(
    'that is saved %s comes back, so it holds nothing',
    async (_how, write) => {
      const page = nextPage();
      const words = 'Which departures\nstill have "space"?';
      const box = field('<div></div>').appendChild(
        document.createElement('textarea'),
      );
      type(box, words);
      expect(page.unsent()).toBe(true);
      localStorage.setItem('drafts', write(words));
      expect(page.unsent()).toBe(false);
      // Typed further, and not saved yet.
      type(box, `${words} And back?`);
      expect(page.unsent()).toBe(true);
    },
  );

  test('that its owner guards holds it, whatever it is', async () => {
    const page = nextPage();
    const guard = (event: Event) => event.preventDefault();
    window.addEventListener('beforeunload', guard);
    expect(await page.reload()).toBe('held');
    window.removeEventListener('beforeunload', guard);
    expect(await page.reload()).toBe('reloading');
  });

  test('that is typed while the page is asked for holds it as well', async () => {
    const page = nextPage();
    const box = field('<input type="text">');
    const asked = page.reload();
    type(box, 'half a word');
    expect(await asked).toBe('held');
    expect(load).not.toHaveBeenCalled();
  });

  test.each([
    ['change', undefined],
    ['drop', 'dataTransfer'],
    ['paste', 'clipboardData'],
  ])(
    'a file that came by %s holds it, though its field is empty again',
    async (kind, carrier) => {
      const page = nextPage();
      const box = field('<input type="file">');
      const files = [{ name: 'plan.pdf' }];
      const event = new Event(kind, { bubbles: true });
      if (carrier) Object.assign(event, { [carrier]: { files } });
      else
        Object.defineProperty(box, 'files', {
          value: files,
          configurable: true,
        });
      box.dispatchEvent(event);
      if (!carrier)
        Object.defineProperty(box, 'files', { value: [], configurable: true });
      expect(await page.reload()).toBe('held');
    },
  );

  test('a choice or a press holds nothing by itself, and is known', async () => {
    const page = nextPage();
    expect(page.touched()).toBe(false);
    for (const html of ['<input type="checkbox">', '<input role="combobox">'])
      type(field(html), 'on');
    expect(page.touched()).toBe(true);
    expect(page.unsent()).toBe(false);
    expect(await page.reload(page.touched)).toBe('held');
    expect(await page.reload()).toBe('reloading');
  });
});
