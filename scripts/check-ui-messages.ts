import { globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript-api';
import { enUSCatalog } from '../src-ui/src/i18n/catalog.en-US';
import type { Translation } from '../src-ui/src/i18n/language';
import { compileUiMessages, isUiMessageSource } from './ui-messages';

const keys = new Map<string, string>();
for (const file of globSync([
  'src-ui/src/**/*.tsx',
  'packages/*/src/**/*.tsx',
])) {
  const relative = file.replaceAll('\\', '/');
  if (!isUiMessageSource(relative)) continue;
  compileUiMessages(readFileSync(file, 'utf8'), relative, (key) =>
    keys.set(key, relative),
  );
}
if (!keys.size) throw new Error('No Station interface messages found');

// UiText is type-only so English labels stay out of the startup bundle.
const uiTextFile = 'src-ui/src/i18n/ui.ts';
const uiText: string[] = [];
const uiTextSource = ts.createSourceFile(
  uiTextFile,
  readFileSync(uiTextFile, 'utf8'),
  ts.ScriptTarget.Latest,
);
(function visit(node: ts.Node) {
  if (ts.isStringLiteral(node)) uiText.push(node.text);
  ts.forEachChild(node, visit);
})(uiTextSource);
if (!uiText.length) throw new Error('No fixed interface labels found');

// Load JSON as data. The tsx ESM loader turns keys such as 'arguments' into
// invalid strict-mode bindings when synthesizing named exports.
const load = createRequire(import.meta.url);
type Entry = { readonly id: string };
// These UI modules need the UI's compiler settings, so load them at run time.
const { SETTINGS_CATALOG, SETTINGS_MESSAGES, SETTINGS_SECTIONS } = load(
  '../src-ui/src/views/settings/settings-catalog.ts',
) as {
  SETTINGS_CATALOG: readonly Entry[];
  SETTINGS_MESSAGES: Record<string, string>;
  SETTINGS_SECTIONS: readonly Entry[];
};
const { SETTINGS_PAGES } = load(
  '../src-ui/src/views/settings/settings-pages.ts',
) as { SETTINGS_PAGES: readonly Entry[] };
const ids = (entries: readonly Entry[]) => entries.map(({ id }) => id);
const settingsFile = 'src-ui/src/views/settings/settings-catalog.ts';
const registries = [
  ['messages', 'src-ui/src/i18n/catalog.en-US.ts', Object.keys(enUSCatalog)],
  ['settings', settingsFile, Object.keys(SETTINGS_MESSAGES)],
  ['pages', 'src-ui/src/views/settings/settings-pages.ts', ids(SETTINGS_PAGES)],
  ['sections', settingsFile, ids(SETTINGS_SECTIONS)],
  ['targets', settingsFile, ids(SETTINGS_CATALOG)],
] as const;

for (const language of ['es', 'ja', 'ar']) {
  const { default: catalog } = load(
    `../src-ui/src/i18n/catalog.${language}.ts`,
  ) as { default: Translation };
  const missing = [...keys].filter(
    ([key]) =>
      !Object.hasOwn(catalog.ui, key) && !Object.hasOwn(catalog.interface, key),
  );
  console.log(
    `${language} has ${missing.length} missing translations across ${keys.size} source messages`,
  );
  for (const [key, file] of missing)
    console.error(`${file} [${language}] ${JSON.stringify(key)}`);
  if (missing.length) process.exitCode = 1;

  const problems = uiText
    .filter(
      (key) =>
        !Object.hasOwn(catalog.ui, key) &&
        !Object.hasOwn(catalog.interface, key),
    )
    .map((key) => `${uiTextFile} [${language}] missing ui ${key}`);
  for (const [group, file, expected] of registries) {
    const known = new Set<string>(expected);
    for (const key of known)
      if (!Object.hasOwn(catalog[group], key))
        problems.push(`${file} [${language}] missing ${group} ${key}`);
    for (const key of Object.keys(catalog[group]))
      if (!known.has(key))
        problems.push(`${file} [${language}] unused ${group} ${key}`);
  }
  console.log(
    `${language} has ${problems.length} missing or unused label and Settings entries`,
  );
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
}
