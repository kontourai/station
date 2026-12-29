import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build, normalizePath, type Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs';
import { packFault, startPacks, stationStartPacks } from '../vite-start-packs';

const makeTempDir = trackTempDirs({
  base: path.resolve('node_modules/.cache'),
});

const APP = {
  'index.html': '<body><script type="module" src="/src/boot.js"></script>',
  'src/boot.js':
    "import { splash } from './splash.js'; splash(); import('./main.js');",
  'src/splash.js': "export const splash = () => console.log('splash');",
  'src/main.js': `
    import { base } from './base.js';
    import { splash } from './splash.js';
    splash(); base();
    import('./home.js'); import('./chat.js');
    window.settings = () => import('./settings.js');
    window.task = () => import('./task.js');`,
  'src/base.js': "export const base = () => console.log('base');",
  'src/home.js': `
    import { base } from './base.js';
    import { button } from './button.js';
    import { small } from './library.js';
    base(); button(); small();`,
  'src/chat.js': `
    import { button } from './button.js';
    import { row } from './row.js';
    button(); row();`,
  'src/button.js':
    "import './button.css'; export const button = () => console.log('button');",
  'src/button.css': '.button { color: red; }',
  'src/row.js': "export const row = () => console.log('row');",
  'src/library.js':
    "export { small } from './small.js'; export * from './large.js';",
  'src/small.js': "export const small = () => console.log('small');",
  'src/large.js': "export const large = () => console.log('large');",
  'src/settings.js': `
    import { button } from './button.js';
    import { large } from './library.js';
    import { form } from './form.js';
    button(); large(); form();`,
  'src/task.js': "import { form } from './form.js'; form();",
  'src/form.js': "export const form = () => console.log('form');",
};

const PACKS = {
  index: ['../index.html'],
  main: ['main.js'],
  'start-shell': ['home.js'],
  'start-chat': ['chat.js'],
};

/** Builds the small app and tells which file holds each module. */
async function cut(
  files: Record<string, string>,
  packs: Parameters<typeof startPacks>[1] = PACKS,
) {
  mkdirSync(path.resolve('node_modules/.cache'), { recursive: true });
  const root = makeTempDir('station-start-packs-');
  mkdirSync(path.join(root, 'src'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const result = await build({
    configFile: false,
    root,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      modulePreload: { polyfill: false },
      rollupOptions: { output: startPacks(path.join(root, 'src'), packs) },
    },
  });
  const { output } = result as Rollup.RollupOutput;
  const chunks = output.filter((file) => file.type === 'chunk');
  const holding = (module: string) =>
    chunks.find((chunk) =>
      chunk.moduleIds.includes(normalizePath(path.join(root, module))),
    );
  /** Everything a page fetches when it asks for this module. */
  const fetched = (module: string) => {
    const names = new Set([holding(module)?.fileName]);
    for (const name of names)
      for (const imported of chunks.find((chunk) => chunk.fileName === name)
        ?.imports ?? [])
        names.add(imported);
    return chunks
      .filter((chunk) => names.has(chunk.fileName))
      .flatMap((chunk) => chunk.moduleIds)
      .map((id) => normalizePath(path.relative(root, id)).split('?')[0])
      .filter((id) => id.startsWith('src'));
  };
  const source = path.join(root, 'src');
  return { chunks, holding, fetched, output, source };
}

describe('what every page loads', () => {
  it('packs only builds that include the Station page, even in the same root', async () => {
    mkdirSync(path.resolve('node_modules/.cache'), { recursive: true });
    const root = makeTempDir('station-entry-');
    writeFileSync(path.join(root, 'index.html'), APP['index.html']);
    mkdirSync(path.join(root, 'src'));
    const entry = path.join(root, 'src/boot.js');
    writeFileSync(entry, 'console.log("standalone");');
    const bundle = (input?: string, replacePage = false) =>
      build({
        root,
        configFile: false,
        plugins: [
          stationStartPacks(root),
          replacePage && {
            name: 'replace-page-after-config',
            options: (options) => ({ ...options, input: entry }),
          },
        ],
        logLevel: 'silent',
        build: { write: false, rollupOptions: { input } },
      });

    await expect(bundle(entry)).resolves.toBeDefined();
    await expect(bundle()).rejects.toThrow(
      'main.tsx is no longer loaded with import()',
    );
    await expect(bundle(path.join(root, 'index.html'))).rejects.toThrow(
      'main.tsx is no longer loaded with import()',
    );
    await expect(bundle(undefined, true)).rejects.toThrow(
      '../index.html is no longer loaded with import()',
    );
  });

  it('goes into the packs, each module into the first that needs it', async () => {
    const { holding } = await cut(APP);
    const shell = holding('src/home.js');
    expect(shell?.name).toBe('start-shell');
    expect(holding('src/button.js')).toBe(shell);
    expect(holding('src/small.js')).toBe(shell);
    const chat = holding('src/chat.js');
    expect(chat?.name).toBe('start-chat');
    expect(holding('src/row.js')).toBe(chat);
  });

  it('leaves the page its own first script, which runs before the app', async () => {
    const { holding } = await cut(APP);
    const first = holding('src/boot.js');
    expect(first?.isEntry).toBe(true);
    expect(first?.imports).toEqual([]);
    expect(holding('src/splash.js')).toBe(first);
    expect(holding('src/base.js')).toBe(holding('src/main.js'));
  });

  it('does not take what an index only passes on', async () => {
    const { holding, fetched } = await cut(APP);
    expect(fetched('src/home.js')).not.toContain('src/large.js');
    expect(holding('src/large.js')).toBe(holding('src/settings.js'));
  });

  it('keeps a stylesheet with the part it belongs to', async () => {
    const { holding } = await cut(APP);
    expect(
      holding('src/button.js')?.moduleIds.some((id) =>
        id.includes('button.css'),
      ),
    ).toBe(true);
  });

  it('puts nothing else into the packs when only another page changes', async () => {
    const before = await cut(APP);
    const after = await cut({
      ...APP,
      'src/large.js': "export const large = () => console.log('larger');",
    });
    // A changed file gets a new name, and whoever names it changes with it.
    const code = (built: typeof before, module: string) =>
      built.holding(module)?.code.replace(/-[\w-]{8}\.js/g, '.js');
    for (const module of ['src/boot.js', 'src/home.js', 'src/chat.js'])
      expect(code(after, module)).toBe(code(before, module));
    expect(code(after, 'src/large.js')).not.toBe(code(before, 'src/large.js'));
  });

  // A browser keeps what it has by its name, so this counts names, not contents.
  it('names again what changed, and everything that names it in turn', async () => {
    const before = await cut(APP);
    const after = await cut({
      ...APP,
      'src/row.js': "export const row = () => console.log('a new row');",
    });
    const had = new Set(before.output.map(({ fileName }) => fileName));
    const again = after.output
      .filter(({ fileName }) => fileName !== 'index.html')
      .filter(({ fileName }) => !had.has(fileName));
    // The app lists every late part by its name, so any change renames it, and
    // with it whatever uses something of the app's: most of a start.
    expect(again.map(({ name }) => name).sort()).toEqual([
      'index',
      'main',
      'settings',
      'start-chat',
      'start-shell',
    ]);
    // What needs nothing of theirs stays with the person.
    for (const module of ['src/form.js', 'src/task.js'])
      expect(had).toContain(after.holding(module)?.fileName);
  });

  it('brings a late part along that must be there when others are not', async () => {
    const files = {
      ...APP,
      'src/button.js': `
        export const button = () => {};
        addEventListener('online', () => import('./recover.js'));`,
      'src/recover.js': "export const recover = () => console.log('again');",
    };
    const packs = { ...PACKS, main: ['main.js', 'recover.js'] };
    const { holding } = await cut(files, packs);
    expect(holding('src/recover.js')).toBe(holding('src/main.js'));
  });

  it.each(['hooks/focusReporter.ts', 'providers/voice/VoiceRuntime.tsx'])(
    'keeps %s out of the initial stream and queue download',
    (part) => {
      const source = path.resolve('src-ui/src');
      const chunks = [
        {
          name: 'start-rest',
          fileName: 'rest.js',
          imports: [],
          moduleIds: [
            normalizePath(path.join(source, 'hooks/ServerEventsMount.tsx')),
          ],
        },
        {
          name: 'start-after',
          fileName: 'after.js',
          imports: [],
          moduleIds: [normalizePath(path.join(source, part))],
        },
      ];
      expect(packFault(chunks, source)).toBeUndefined();
      expect(
        packFault([{ ...chunks[0], imports: ['after.js'] }, chunks[1]], source),
      ).toContain("start-rest can't open without start-after");
      expect(
        packFault([{ ...chunks[0], moduleIds: chunks[1].moduleIds }], source),
      ).toContain(part + ' is in start-rest instead of start-after');
    },
  );

  it('refuses a pack that needs a later one', async () => {
    const { chunks, source } = await cut(APP);
    expect(packFault(chunks, source, PACKS)).toBeUndefined();
    // Chat needs the shell's button. Listed the other way round, it says so.
    expect(
      packFault(chunks, source, {
        'start-chat': ['chat.js'],
        'start-shell': ['home.js'],
      }),
    ).toContain("start-chat can't open without start-shell");
  });

  it('refuses a part that something before it has taken along', async () => {
    const { chunks, source } = await cut({
      ...APP,
      'src/base.js': "export { row as base } from './row.js';",
      'src/chat.js': "export { row } from './row.js';",
    });
    expect(
      packFault(chunks, source, { ...PACKS, 'start-chat': ['row.js'] }),
    ).toContain('row.js is in main instead of start-chat');
  });

  describe('a page outside the workspace', () => {
    const files = {
      ...APP,
      'src/main.js': `${APP['src/main.js']}
        window.signIn = () => import('./account/sign-in.js');`,
      'src/account/sign-in.js': `
        import { button } from '../button.js';
        import { welcome } from './welcome.js';
        button(); welcome(); window.guest = () => import('./guest.js');`,
      'src/account/welcome.js':
        "export const welcome = () => console.log('welcome');",
      // Nobody lists it: it is found by its folder.
      'src/account/guest.js': "import { row } from '../row.js'; row();",
    };
    const { 'start-shell': shell, 'start-chat': chat, ...first } = PACKS;
    const packs = {
      ...first,
      'start-entry': { sharedWith: ['account/'], within: false },
      'start-guest': { sharedWith: ['account/'], within: true },
      'start-shell': shell,
      'start-chat': chat,
    };

    it('gets its share of the start, and no more', async () => {
      const { chunks, fetched, holding, source } = await cut(files, packs);
      expect(holding('src/button.js')?.name).toBe('start-entry');
      expect(holding('src/row.js')?.name).toBe('start-guest');
      // Its own code stays out of everybody's start.
      expect(holding('src/account/welcome.js')).toBe(
        holding('src/account/sign-in.js'),
      );
      for (const module of ['src/home.js', 'src/row.js'])
        expect(fetched('src/account/sign-in.js')).not.toContain(module);
      expect(fetched('src/account/guest.js')).not.toContain('src/chat.js');
      expect(packFault(chunks, source, packs)).toBeUndefined();
    });

    it('that would bring Home along stops the build', async () => {
      const { chunks, source } = await cut(files);
      expect(packFault(chunks, source, packs)).toContain(
        "can't open without start-shell",
      );
    });
  });

  it('refuses a large package at the start, however deep it is imported', async () => {
    const files = {
      'node_modules/shiki/package.json':
        '{"name":"shiki","type":"module","main":"index.js"}',
      'node_modules/shiki/index.js':
        "export const highlight = () => console.log('colours');",
    };
    const row =
      "import { highlight } from 'shiki'; export const row = () => highlight();";
    await expect(cut({ ...APP, ...files, 'src/row.js': row })).rejects.toThrow(
      'chat.js now brings shiki into every first visit',
    );
    // Loaded late, it is as welcome as anything else.
    const late =
      "export const row = () => import('shiki').then((it) => it.highlight());";
    await expect(
      cut({ ...APP, ...files, 'src/row.js': late }),
    ).resolves.toBeDefined();
  });

  it('refuses a part that is not loaded late any more', async () => {
    await expect(
      cut(APP, { ...PACKS, 'start-shell': ['home.js', 'row.js'] }),
    ).rejects.toThrow('row.js is no longer loaded with import()');
  });
});

describe('what only some pages load', () => {
  it('is fetched by exactly the parts that need it', async () => {
    const { holding, fetched } = await cut(APP);
    expect(holding('src/form.js')).not.toBe(holding('src/settings.js'));
    expect(holding('src/form.js')).not.toBe(holding('src/task.js'));
    expect(fetched('src/task.js').sort()).toEqual([
      'src/form.js',
      'src/task.js',
    ]);
    expect(fetched('src/settings.js')).toContain('src/form.js');
    expect(fetched('src/settings.js')).not.toContain('src/task.js');
  });
});
