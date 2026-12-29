import path from 'node:path';
import { normalizePath, type Plugin } from 'vite';

/**
 * What every page of Station loads when it opens, in the order it is needed:
 * late parts (`import()`) that no page goes without.
 *
 * Left to itself the bundler gives each distinct set of late parts that share
 * a module a file of its own. Home needed 198 scripts that way, 156 of them
 * under 2 KB, and an address without HTTP/2 brings six at a time. Everything
 * below is needed on every page anyway, so putting it together costs no page a
 * byte. A part that only some pages need does NOT belong here.
 *
 * `sharedWith` names the folders of pages outside the workspace, which do
 * without all this. A pack like that takes what a start has in common with the
 * late parts in them, so none loads Home and Chat for three small names
 * (`packFault` refuses it). `within: false` means the ones the app itself asks
 * for, `true` those that such a page asks for in turn.
 */
type Pack =
  | readonly string[]
  | { readonly sharedWith: readonly string[]; readonly within: boolean };
type Packs = Readonly<Record<string, Pack>>;

const OUTSIDE = ['views/account/', 'views/share/'];
const ENTRY = '../index.html';

const START_PACKS: Packs = {
  // The page's own small script, which shows the start screen, and the app it
  // then asks for. They stay as they are.
  index: [ENTRY],
  // What brings back a part that did not arrive has to be here by then.
  main: ['main.tsx', 'components/recoverLazyBoundaries.ts'],
  // Finds out whether Home and Chat work, and opens Safe mode if they don't:
  // it needs nothing that comes after it (`packFault`).
  'start-guard': ['app-shell/ShellBootBoundary.tsx'],
  // Signing in, and reading a shared answer.
  'start-entry': { sharedWith: OUTSIDE, within: false },
  // What a guest opens from there: Tasks and Projects.
  'start-guest': { sharedWith: OUTSIDE, within: true },
  'start-connect': ['components/OnboardingGate.tsx'],
  'start-shell': [
    'components/project-sidebar/QuietSidebar.tsx',
    'components/registry/PluginRegistryGate.tsx',
    'views/HomeView.tsx',
    'views/home/HomeWorkspacePane.tsx',
  ],
  'start-chat': [
    'workspace-panes/RegionPaneHost.tsx',
    'components/chat-dock/ChatDock.tsx',
    'components/chat-dock/ConversationOpenRevalidator.tsx',
  ],
  'start-rest': [
    'components/DeferredAppOverlays.tsx',
    'components/StationLaunchChecks.tsx',
    'components/CustomAppearanceBridge.tsx',
    'components/project-sidebar/CustomizeAttention.tsx',
    'hooks/OutboundQueueFlushMount.tsx',
    'hooks/ServerEventsMount.tsx',
    'views/project-page/ProjectWaitingOnYouSource.tsx',
  ],
  // These owners already wait for the first view or an interaction. The
  // event stream and outbox in start-rest should not fetch them on Home.
  'start-after': ['hooks/focusReporter.ts', 'providers/voice/VoiceRuntime.tsx'],
};

/**
 * Large packages that a start does without: code highlighting, Markdown, the
 * terminal, documents and graphs. A plain import on the way from a start part
 * would put one into every first visit, and nobody would see why it is slow.
 */
const NEVER_AT_THE_START =
  /\/node_modules\/(shiki|@shikijs|micromark|mdast-util-[^/]+|react-markdown|@xterm|pdfjs-dist|cytoscape|mermaid)\//;

interface ModuleInfo {
  isEntry: boolean;
  importedIds: readonly string[];
  dynamicImporters: readonly string[];
  dynamicallyImportedIds: readonly string[];
  moduleSideEffects: boolean | 'no-treeshake';
  /** An ESTree program. */
  ast: any;
}
interface ModuleGraph {
  getModuleIds(): IterableIterator<string>;
  getModuleInfo(id: string): ModuleInfo | null;
}

/**
 * The bundler's `output` options. Every part above goes with all it needs,
 * except what an earlier pack took.
 */
export function startPacks(sourceRoot: string, parts: Packs = START_PACKS) {
  let packs: Map<string, string> | undefined;
  return {
    manualChunks(id: string, graph: ModuleGraph) {
      packs ??= assign(sourceRoot, parts, graph);
      return packs.get(id);
    },
    // Without this the bundler adds whatever a module imports, used or not: one
    // name from an index would bring the whole package.
    onlyExplicitManualChunks: true,
  };
}

/**
 * The packs for the app in `appRoot`, and for no other: something else built
 * with the same configuration has none of these parts.
 */
export function stationStartPacks(appRoot: string): Plugin {
  const source = path.join(appRoot, 'src');
  return {
    name: 'station-start-packs',
    apply({ root = '', build }, { command }) {
      if (command !== 'build' || path.resolve(root) !== path.resolve(appRoot))
        return false;
      // A browser fixture can name its own entry under the same root.
      // Station uses Vite's default. Never infer a fixture from a missing file.
      const input = build?.rollupOptions?.input;
      if (!input) return true;
      const entries =
        typeof input === 'string' ? [input] : Object.values(input);
      return entries.some(
        (file) =>
          normalizePath(path.resolve(root, file)) === idOf(source, ENTRY),
      );
    },
    config: () => ({
      build: { rollupOptions: { output: startPacks(source) } },
    }),
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter(
        (file) => file.type === 'chunk',
      );
      const fault = packFault(chunks, source);
      if (fault) this.error(fault);
    },
  };
}

interface Chunk {
  name: string;
  fileName: string;
  imports: readonly string[];
  moduleIds: readonly string[];
}

/**
 * What is wrong with the files of a finished build, if anything:
 * - A listed part is not in its own pack. Something before it imports it, and
 *   what breaks in it would break there.
 * - A pack loads a later one. For Safe mode's that would be the code whose
 *   faults it must outlive.
 * - A page outside the workspace loads what comes after its own packs.
 */
export function packFault(
  chunks: readonly Chunk[],
  sourceRoot: string,
  packs: Packs = START_PACKS,
): string | undefined {
  const order = Object.keys(packs);
  const holding = (id: string) =>
    chunks.find(({ moduleIds }) => moduleIds.includes(id));
  /** The first pack of `refused` that comes along with `first`. */
  const brings = (first: Chunk, refused: readonly string[]) => {
    const loaded = new Set([first]);
    for (const { name, imports } of loaded) {
      if (refused.includes(name)) return name;
      for (const chunk of chunks)
        if (imports.includes(chunk.fileName)) loaded.add(chunk);
    }
    return undefined;
  };
  const say = (what: string, pack: string) =>
    `${what} can't open without ${pack}, which comes later (scripts/vite-start-packs.ts)`;
  for (const [index, [pack, parts]] of Object.entries(packs).entries()) {
    const later = order.slice(index + 1);
    const own = chunks.find(({ name }) => name === pack);
    const needed = own && brings(own, later);
    if (needed) return say(pack, needed);
    if ('sharedWith' in parts) continue;
    for (const part of parts) {
      const at = holding(idOf(sourceRoot, part));
      if (at && at.name !== pack)
        return `${part} is in ${at.name} instead of ${pack}: something before it imports it (scripts/vite-start-packs.ts)`;
    }
  }
  const outside = order.filter((name) => 'sharedWith' in packs[name]!);
  const inside = order.slice(order.indexOf(outside.at(-1) ?? '') + 1);
  for (const parts of Object.values(packs)) {
    if (!('sharedWith' in parts)) continue;
    const folders = parts.sharedWith.map((folder) => idOf(sourceRoot, folder));
    for (const chunk of chunks) {
      const page = chunk.moduleIds.find((id) =>
        folders.some((folder) => id.startsWith(folder)),
      );
      const needed = page && brings(chunk, inside);
      if (needed) return say(path.posix.basename(page), needed);
    }
  }
  return undefined;
}

/** The bundler writes every path with `/`, on Windows too. */
const idOf = (sourceRoot: string, part: string) =>
  normalizePath(path.join(sourceRoot, part));

function assign(sourceRoot: string, start: Packs, graph: ModuleGraph) {
  const packs = new Map<string, string>();
  const needs = neededModules(graph);
  /** Late parts asked for by what is placed so far. */
  const late = new Set<string>();
  const place = (id: string, pack: string) => {
    packs.set(id, pack);
    for (const part of graph.getModuleInfo(id)?.dynamicallyImportedIds ?? [])
      late.add(part);
  };
  /** Everything `root` needs that has no place yet. */
  const reach = (root: string) => {
    const found = new Set([root]);
    for (const id of found) {
      // Whoever asks for a late part can use every name it passes on.
      const asked = graph.getModuleInfo(id)?.dynamicImporters.length;
      for (const needed of needs(id, Boolean(asked)))
        if (!packs.has(needed)) found.add(needed);
    }
    return found;
  };
  const entries = Object.entries(start);
  /** What the packs after this one will take. */
  const neededAfter = (index: number) => {
    const needed = new Set<string>();
    for (const [, parts] of entries.slice(index + 1))
      if (!('sharedWith' in parts))
        for (const part of parts)
          for (const id of reach(idOf(sourceRoot, part))) needed.add(id);
    return needed;
  };
  for (const [index, [pack, parts]] of entries.entries()) {
    if ('sharedWith' in parts) {
      const later = neededAfter(index);
      const folders = parts.sharedWith.map((one) => idOf(sourceRoot, one));
      for (const page of [...graph.getModuleIds()].filter(
        (id) =>
          folders.some((folder) => id.startsWith(folder)) &&
          graph.getModuleInfo(id)?.dynamicImporters.length &&
          late.has(id) !== parts.within,
      ))
        for (const found of reach(page))
          if (later.has(found)) place(found, pack);
      continue;
    }
    for (const part of parts) {
      const id = idOf(sourceRoot, part);
      const info = graph.getModuleInfo(id);
      if (!info?.isEntry && !info?.dynamicImporters.length)
        throw new Error(
          `${part} is no longer loaded with import(); correct START_PACKS in scripts/vite-start-packs.ts`,
        );
      if (packs.has(id)) continue;
      for (const found of reach(id)) {
        const heavy = NEVER_AT_THE_START.exec(found)?.[1];
        if (heavy)
          throw new Error(
            `${part} now brings ${heavy} into every first visit; load what needs it with import() (scripts/vite-start-packs.ts)`,
          );
        place(found, pack);
      }
    }
  }

  // Everything else goes with exactly the late parts that need it, so none of
  // them loads a file it has no use for. The bundler would do the same, but it
  // misjudges what is loaded already once there are packs, and puts unrelated
  // parts together.
  const users = new Map<string, number[]>();
  const parts = [...late].filter((id) => !packs.has(id));
  for (let index = 0; index < parts.length; index += 1)
    for (const id of reach(parts[index])) {
      const known = users.get(id);
      if (known) known.push(index);
      else users.set(id, [index]);
      for (const next of graph.getModuleInfo(id)?.dynamicallyImportedIds ?? [])
        if (!packs.has(next) && !late.has(next)) {
          late.add(next);
          parts.push(next);
        }
    }
  const names = new Map<string, string>();
  const taken = new Set(Object.keys(start));
  for (const [id, by] of [...users].sort(
    ([a], [b]) => Number(late.has(b)) - Number(late.has(a)),
  )) {
    const group = by.join();
    let name = names.get(group);
    if (!name) {
      const own = path.posix.basename(id.split('?')[0]).replace(/\..*$/, '');
      name = own;
      for (let count = 2; taken.has(name); count += 1) name = `${own}-${count}`;
      taken.add(name);
      names.set(group, name);
    }
    packs.set(id, name);
  }
  return packs;
}

/** One module's imports and exports by name, with sources resolved. */
interface Names {
  /** Local name → where it is imported from (`*` for the whole module). */
  imports: Map<string, { from: string; name: string }>;
  /** Exported name → the module it only passes on. */
  passed: Map<string, { from: string; name: string }>;
  /** Every name this module declares and exports itself. */
  own: Set<string>;
  /** `export * from`. */
  stars: string[];
  /** Imported without a name: for what it does. */
  bare: string[];
  /** Whether it does more than declare. */
  acts: boolean;
}

/**
 * The modules a module really needs. Following `importedIds` alone would pull
 * in whole packages: an index passes on hundreds of modules, and a caller
 * needs only those behind the names it imports.
 */
function neededModules(graph: ModuleGraph) {
  const known = new Map<string, Names | undefined>();
  const namesOf = (id: string) => {
    if (!known.has(id)) known.set(id, readNames(graph.getModuleInfo(id)));
    return known.get(id);
  };
  /** Whether importing it does something, whoever uses a name from it. */
  const runsAnyway = (id: string) => {
    const effects = graph.getModuleInfo(id)?.moduleSideEffects;
    // `no-treeshake` marks a stylesheet: its script is empty, its styles aren't.
    return (
      effects === 'no-treeshake' ||
      (effects !== false && namesOf(id)?.acts !== false)
    );
  };

  /** Adds the module that declares `name`, and those that run on the way. */
  const declaring = (
    id: string,
    name: string,
    into: Set<string>,
    seen = new Set<string>(),
  ): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const names = namesOf(id);
    if (runsAnyway(id)) into.add(id);
    if (!names || names.own.has(name)) {
      into.add(id);
      return true;
    }
    if (name === '*') {
      into.add(id);
      for (const one of allOf(id))
        if (one.from !== id) declaring(one.from, one.name, into, new Set(seen));
      return true;
    }
    const passed = names.passed.get(name);
    if (passed) return declaring(passed.from, passed.name, into);
    return names.stars.some((star) => declaring(star, name, into, seen));
  };

  /** Every name `export * from` passes on. */
  const allOf = (
    id: string,
    seen = new Set<string>(),
  ): { from: string; name: string }[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    const names = namesOf(id);
    if (!names) return [{ from: id, name: '*' }];
    return [
      ...[...names.own].map((name) => ({ from: id, name })),
      ...names.passed.values(),
      ...names.stars.flatMap((star) => allOf(star, seen)),
    ];
  };

  return (id: string, passedOn = false): Iterable<string> => {
    const names = namesOf(id);
    if (!names) return graph.getModuleInfo(id)?.importedIds ?? [];
    const into = new Set<string>();
    if (passedOn)
      for (const { from, name } of [
        ...names.passed.values(),
        ...names.stars.flatMap((star) => allOf(star)),
      ])
        if (!declaring(from, name, into)) into.add(from);
    for (const { from, name } of names.imports.values())
      if (!declaring(from, name, into)) into.add(from);
    // What it only passes on is needed by whoever asks for it, unless it runs.
    for (const from of [
      ...names.bare,
      ...names.stars,
      ...[...names.passed.values()].map((passed) => passed.from),
    ])
      if (runsAnyway(from)) into.add(from);
    return into;
  };
}

function readNames(info: ModuleInfo | null): Names | undefined {
  if (!info?.ast) return undefined;
  const names: Names = {
    imports: new Map(),
    passed: new Map(),
    own: new Set(),
    stars: [],
    bare: [],
    acts: !info.ast.body.every(onlyDeclares),
  };
  // Rollup lists each source once, in the order the module first names it.
  const sources = new Map<string, string>();
  for (const { source } of info.ast.body)
    if (source && !sources.has(source.value))
      sources.set(source.value, info.importedIds[sources.size]);
  const text = (node: any): string => node.name ?? node.value;
  for (const node of info.ast.body) {
    const from = node.source && sources.get(node.source.value);
    if (node.type === 'ImportDeclaration') {
      if (!node.specifiers.length) names.bare.push(from);
      for (const one of node.specifiers)
        names.imports.set(one.local.name, {
          from,
          name:
            one.type === 'ImportNamespaceSpecifier'
              ? '*'
              : one.type === 'ImportDefaultSpecifier'
                ? 'default'
                : text(one.imported),
        });
    } else if (node.type === 'ExportAllDeclaration') {
      if (node.exported)
        names.passed.set(text(node.exported), { from, name: '*' });
      else names.stars.push(from);
    } else if (node.type === 'ExportDefaultDeclaration')
      names.own.add('default');
    else if (node.type === 'ExportNamedDeclaration') {
      for (const one of node.specifiers)
        if (from)
          names.passed.set(text(one.exported), { from, name: text(one.local) });
        else names.own.add(text(one.exported));
      const declared = node.declaration;
      if (declared?.id) names.own.add(declared.id.name);
      for (const one of declared?.declarations ?? [])
        if (one.id.type === 'Identifier') names.own.add(one.id.name);
        // A pattern (`export const { a, b } = …`): no list, so no answer.
        else return undefined;
    }
  }
  // `import { a } from …; export { a }` passes `a` on as well.
  for (const node of info.ast.body)
    if (node.type === 'ExportNamedDeclaration' && !node.source)
      for (const one of node.specifiers) {
        const imported = names.imports.get(text(one.local));
        if (!imported) continue;
        names.own.delete(text(one.exported));
        names.passed.set(text(one.exported), imported);
      }
  return names;
}

/** A top-level statement without an effect of its own. */
function onlyDeclares(node: any): boolean {
  switch (node?.type) {
    case undefined:
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
    case 'FunctionDeclaration':
    case 'ClassDeclaration':
    case 'EmptyStatement':
      return true;
    case 'ExportNamedDeclaration':
    case 'ExportDefaultDeclaration':
      return onlyDeclares(node.declaration) || onlyValue(node.declaration);
    case 'VariableDeclaration':
      return node.declarations.every(
        (one: any) => one.id.type === 'Identifier' && onlyValue(one.init),
      );
    default:
      return false;
  }
}

const PLAIN_COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);

/** An expression that only makes a value. */
function onlyValue(node: any): boolean {
  switch (node?.type) {
    case undefined:
    case 'Literal':
    case 'Identifier':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
    case 'ClassExpression':
      return true;
    case 'TemplateLiteral':
      return node.expressions.every(onlyValue);
    case 'ArrayExpression':
      return node.elements.every(onlyValue);
    case 'ObjectExpression':
      return node.properties.every(
        (one: any) =>
          onlyValue(one.argument ?? one.value) &&
          (!one.computed || onlyValue(one.key)),
      );
    case 'SpreadElement':
    case 'UnaryExpression':
      return onlyValue(node.argument);
    case 'BinaryExpression':
    case 'LogicalExpression':
      return onlyValue(node.left) && onlyValue(node.right);
    case 'ConditionalExpression':
      return [node.test, node.consequent, node.alternate].every(onlyValue);
    case 'MemberExpression':
      return onlyValue(node.object);
    case 'NewExpression':
      return (
        PLAIN_COLLECTIONS.has(node.callee.name) &&
        node.arguments.every(onlyValue)
      );
    default:
      return false;
  }
}
