import { globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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

// Load JSON as data. The tsx ESM loader turns keys such as 'arguments' into
// invalid strict-mode bindings when synthesizing named exports.
const load = createRequire(import.meta.url);
for (const language of ['es', 'ja', 'ar']) {
  const { default: catalog } = load(
    `../src-ui/src/i18n/catalog.${language}.ts`,
  );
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
}
