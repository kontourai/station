import { documentSections, headingId } from './documentation-model.mjs';

export const MODULE_MAP_INDEX = 'docs/architecture/module-map.md';
const SUBSYSTEM_LINK =
  /^- \[[^\]\r\n]+\]\((modules\/[a-z][a-z0-9-]*\.md)\)\r?$/gm;

export function isModuleMapPath(path) {
  return (
    path === MODULE_MAP_INDEX ||
    /^docs\/architecture\/modules\/[a-z][a-z0-9-]*\.md$/.test(path)
  );
}

export function readModuleMap(read) {
  const index = read(MODULE_MAP_INDEX);
  const paths = [...index.matchAll(SUBSYSTEM_LINK)].map(
    ([, link]) => `docs/architecture/${link}`,
  );
  if (!paths.length || new Set(paths).size !== paths.length)
    throw new Error('The module map index must link to each subsystem once.');

  const sources = new Map([[MODULE_MAP_INDEX, index]]);
  const modules = paths.flatMap((path) => {
    const source = read(path);
    sources.set(path, source);
    const sections = documentSections(source);
    if (!sections.length) throw new Error(`Missing module sections in ${path}`);
    return sections.map(({ title, text }) => {
      const id = headingId(title);
      return { title, id, path, document: `${path}#${id}`, text };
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
