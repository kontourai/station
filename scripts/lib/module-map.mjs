import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { documentSections, headingId } from './documentation-model.mjs';

export const MODULE_MAP_INDEX = 'docs/architecture/module-map.md';
const MODULE_MAP_DIRECTORY = 'docs/architecture/modules';
const SUBSYSTEM_LINK =
  /^- \[[^\]\r\n]+\]\((modules\/[a-z][a-z0-9-]*\.md)\)\r?$/gm;

export function isModuleMapPath(path) {
  return (
    path === MODULE_MAP_INDEX ||
    /^docs\/architecture\/modules\/[a-z][a-z0-9-]*\.md$/.test(path)
  );
}

export function moduleMapInputPaths(root) {
  const subsystems = readdirSync(join(root, MODULE_MAP_DIRECTORY), {
    withFileTypes: true,
  })
    .filter((entry) => !entry.isDirectory() && /\.md$/i.test(entry.name))
    .map(({ name }) => `${MODULE_MAP_DIRECTORY}/${name}`)
    .sort();
  return [MODULE_MAP_INDEX, ...subsystems];
}

export function readModuleMap(
  root,
  read = (path) => readFileSync(join(root, path), 'utf8'),
) {
  const index = read(MODULE_MAP_INDEX);
  const paths = [...index.matchAll(SUBSYSTEM_LINK)].map(
    ([, link]) => `docs/architecture/${link}`,
  );
  const linkedPaths = new Set(paths);
  if (!paths.length || linkedPaths.size !== paths.length)
    throw new Error('The module map index must link to each subsystem once.');

  const [, ...subsystems] = moduleMapInputPaths(root);
  const unlinked = subsystems.filter((path) => !linkedPaths.has(path));
  if (unlinked.length)
    throw new Error(`Unlinked module map files: ${unlinked.join(', ')}`);

  const sources = new Map([[MODULE_MAP_INDEX, index]]);
  const modules = paths.flatMap((path) => {
    const source = read(path);
    sources.set(path, source);
    const sections = documentSections(source);
    if (!sections.length) throw new Error(`Missing module sections in ${path}`);
    return sections.map(({ title, text, body }) => {
      const id = headingId(title);
      return { title, id, path, document: `${path}#${id}`, text, body };
    });
  });
  return { sources, modules };
}

export function moduleOwnership(files, sources, parents) {
  const directories = new Set();
  const tracked = new Set(files);
  for (const path of tracked) {
    const parent = parents.find((prefix) => path.startsWith(prefix));
    if (!parent) continue;
    const slash = path.indexOf('/', parent.length);
    if (slash !== -1) directories.add(path.slice(0, slash));
  }
  const text = [...sources.values()].join('\n');
  const findings = [...directories].sort().flatMap((path) => {
    const named = new RegExp(`${RegExp.escape(path)}(?![\\w.-])`);
    return named.test(text) || tracked.has(`${path}/README.md`)
      ? []
      : [
          {
            kind: 'unowned-module',
            path,
            detail:
              'named neither in ' +
              MODULE_MAP_INDEX +
              ' nor by its own README.md',
          },
        ];
  });
  return { findings, scanned: directories.size };
}
