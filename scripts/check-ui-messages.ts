// Checks that every interface file can go through the translation build step,
// and that each translated sentence
// keeps its placeholders. A missing translation shows in English, so it is
// counted here and never fails the check.
import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript-api';
import ar from '../src-ui/src/i18n/catalog.ar';
import { enUSCatalog } from '../src-ui/src/i18n/catalog.en-US';
import es from '../src-ui/src/i18n/catalog.es';
import ja from '../src-ui/src/i18n/catalog.ja';
import type { Translation } from '../src-ui/src/i18n/language';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { compileUiMessages, isUiMessageSource } from './ui-messages';

const placeholders = (text: string) =>
  (text.match(/\{[^{}]+\}/g) ?? []).sort().join();

// These static labels are looked up where the route, sidebar or host is
// rendered. Never collect a view override or a computer name as a key.
const destinations = 'src-ui/src/app-shell/destination-registry.ts';
const frames = 'src-ui/src/app-shell/page-frame-registry.ts';
const header = 'src-ui/src/components/header/utils.ts';
const crumbs = 'src-ui/src/components/header/section-crumbs.ts';
const hosts = 'src-ui/src/components/host-action/host-action-copy.ts';

const errors = 'src-ui/src/utils/chatErrorTranslation.ts';
const routeFailure = 'src-ui/src/utils/modelRouteFailure.ts';
const scenes = 'src-ui/src/lib/appearance-scenes.ts';
const fonts = 'src-ui/src/lib/font-preferences.ts';
const settings = 'src-ui/src/views/settings/settings-catalog.ts';
const summaries = 'src-ui/src/views/settings/SettingDescription.tsx';
const scopes = 'src-ui/src/views/settings/SettingsScopeBadge.tsx';
const registry = [
  'packages/contracts/src/device-settings.ts',
  'packages/contracts/src/settings-registry.ts',
];
const staticFiles = [
  errors,
  routeFailure,
  scenes,
  fonts,
  destinations,
  frames,
  hosts,
  header,
  crumbs,
  settings,
  ...registry,
];

export function inspectSource(source: string, file: string) {
  const messages: string[] = [];
  try {
    if (staticFiles.includes(file) || file === summaries || file === scopes) {
      const tree = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
      );
      function collectLabel(value: ts.Expression) {
        if (ts.isStringLiteralLike(value)) messages.push(value.text);
        else if (ts.isConditionalExpression(value)) {
          collectLabel(value.whenTrue);
          collectLabel(value.whenFalse);
        }
      }
      function visit(node: ts.Node) {
        if (
          file === routeFailure &&
          ts.isReturnStatement(node) &&
          node.expression &&
          ts.isBlock(node.parent) &&
          ts.isFunctionDeclaration(node.parent.parent) &&
          node.parent.parent.name?.text === 'modelRouteFailureLabel'
        )
          collectLabel(node.expression);
        if (
          file === errors &&
          ts.isVariableDeclaration(node) &&
          node.name.getText() === 'SIGN_IN_ELSEWHERE' &&
          node.initializer
        )
          collectLabel(node.initializer);
        if (ts.isPropertyAssignment(node)) {
          const name = node.name.getText();
          const value = node.initializer;
          // Only the fixed incident labels reach the notice. Bodies can
          // contain the original server response.
          if (
            file === errors &&
            (name === 'title' || name === 'hint') &&
            ts.isObjectLiteralExpression(node.parent) &&
            node.parent.properties.some(
              (prop) =>
                ts.isPropertyAssignment(prop) &&
                prop.name.getText() === 'incident',
            )
          )
            collectLabel(value);
          const container = node.parent.parent;
          const declaration = ts.isAsExpression(container)
            ? container.parent
            : container;
          if (
            ts.isStringLiteralLike(value) &&
            (((file === scopes || registry.includes(file)) &&
              /^(label|description|help)$/.test(name)) ||
              (file === settings && name === 'title') ||
              file === scenes ||
              (file === fonts && name === 'label') ||
              ((file === settings || file === summaries) &&
                ts.isVariableDeclaration(declaration) &&
                ['SETTINGS_MESSAGES', 'SUMMARIES'].includes(
                  declaration.name.getText(),
                )) ||
              (file === crumbs && (name === 'label' || name === 'heading')) ||
              (file === header &&
                (name === 'projectPage' ||
                  (ts.isVariableDeclaration(declaration) &&
                    declaration.name.getText() === 'SECTION_LABELS'))))
          )
            messages.push(value.text);
          if (
            file === destinations &&
            name === 'label' &&
            ts.isArrowFunction(value) &&
            ts.isStringLiteralLike(value.body)
          )
            messages.push(value.body.text);
          if (
            file === frames &&
            /^(title|subtitle|eyebrow)$/.test(name) &&
            ts.isStringLiteralLike(value)
          )
            messages.push(value.text);
        }
        if (file === header) {
          if (
            ts.isVariableDeclaration(node) &&
            node.name.getText() === 'ACCOUNT_TITLE' &&
            node.initializer &&
            ts.isStringLiteralLike(node.initializer)
          )
            messages.push(node.initializer.text);
          if (
            ts.isReturnStatement(node) &&
            node.expression &&
            ts.isStringLiteralLike(node.expression)
          )
            messages.push(node.expression.text);
        }
        if (
          file === hosts &&
          ts.isCallExpression(node) &&
          node.expression.getText() === 'text' &&
          node.arguments[0] &&
          ts.isStringLiteralLike(node.arguments[0])
        )
          messages.push(node.arguments[0].text);
        ts.forEachChild(node, visit);
      }
      visit(tree);
      if (staticFiles.includes(file))
        return { messages, problems: [] as string[] };
    }
    const result = compileUiMessages(source, file, (key) => messages.push(key));
    const { diagnostics } = ts.transpileModule(result?.code ?? '', {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: {
        jsx: ts.JsxEmit.Preserve,
        target: ts.ScriptTarget.ESNext,
      },
    });
    return {
      messages,
      problems: (diagnostics ?? []).map(
        ({ messageText }) =>
          `${file}: the translated code does not parse: ${ts.flattenDiagnosticMessageText(messageText, ' ')}`,
      ),
    };
  } catch (error) {
    return { messages, problems: [`${file}: ${(error as Error).message}`] };
  }
}

export function inspectTranslation(
  language: string,
  translation: Translation,
  messages: ReadonlySet<string>,
) {
  const english: Readonly<Partial<Record<string, string>>> = enUSCatalog;
  const problems: string[] = [];
  const entries = [
    ...Object.entries(translation.messages).map(
      ([key, text]) => [key, english[key], text] as const,
    ),
    ...Object.entries(translation.interface).map(
      ([key, text]) => [key, key, text] as const,
    ),
  ];
  for (const [key, source, text] of entries) {
    if (!text?.trim()) problems.push(`${language}: "${key}" is empty`);
    else if (
      source !== undefined &&
      placeholders(source) !== placeholders(text)
    )
      problems.push(`${language}: "${key}" changes its placeholders`);
  }
  const missing = [...messages].filter(
    (key) => !Object.hasOwn(translation.interface, key),
  );
  const unused = Object.keys(translation.interface).filter(
    (key) => !messages.has(key),
  );
  return { problems, missing, unused };
}

/** Files this branch or the working tree changes; none when Git cannot say. */
function changedFiles(): ReadonlySet<string> {
  const git = (...args: string[]) =>
    execFileSyncBounded('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
  try {
    const base = git('merge-base', 'origin/main', 'HEAD');
    return new Set(git('diff', '--name-only', base).split('\n'));
  } catch {
    return new Set();
  }
}

/** Sentences of the changed files that at least one language lacks. */
export function untranslatedByFile(
  sentences: ReadonlyMap<string, readonly string[]>,
  changed: ReadonlySet<string>,
  translations: readonly Translation[],
) {
  return [...sentences].flatMap(([file, keys]) => {
    if (!changed.has(file)) return [];
    const missing = [...new Set(keys)].filter((key) =>
      translations.some(({ interface: words }) => !Object.hasOwn(words, key)),
    );
    return missing.length ? [{ file, missing }] : [];
  });
}

export function checkUiMessages() {
  const list = process.argv.includes('--list');
  const files = globSync(['src-ui/src/**/*.tsx', 'packages/*/src/**/*.tsx'])
    .map((file) => file.replaceAll('\\', '/'))
    .filter(isUiMessageSource);
  files.push(...staticFiles);
  const messages = new Set<string>();
  const sentences = new Map<string, readonly string[]>();
  const problems: string[] = [];
  for (const file of files) {
    const result = inspectSource(readFileSync(file, 'utf8'), file);
    for (const key of result.messages) messages.add(key);
    sentences.set(file, result.messages);
    problems.push(...result.problems);
  }
  if (!messages.size) problems.push('No interface text found');
  console.log(
    `[i18n] ${messages.size} sentences in ${files.length} interface files`,
  );
  for (const [language, translation] of Object.entries({ es, ja, ar })) {
    const result = inspectTranslation(language, translation, messages);
    problems.push(...result.problems);
    console.log(
      `[i18n] ${language}: ${result.missing.length} show in English, ${result.unused.length} unused`,
    );
    if (list) {
      for (const key of result.missing)
        console.log(`missing ${language}: ${key}`);
      for (const key of result.unused)
        console.log(`unused ${language}: ${key}`);
    }
  }
  for (const { file, missing } of untranslatedByFile(
    sentences,
    changedFiles(),
    [es, ja, ar],
  )) {
    console.log(`[i18n] for information, needs words later: ${file}`);
    for (const key of missing) console.log(`  ${key}`);
  }
  for (const problem of problems) console.error(`FAIL: ${problem}`);
  if (problems.length) process.exitCode = 1;
}
