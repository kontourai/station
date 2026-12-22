#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript-api';
import { isTestPath, trackedFiles } from './lib/hygiene/source-text.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  MODULE_MAP_INDEX,
  moduleOwnership,
  readModuleMap,
} from './lib/module-map.mjs';

const BASELINE = 'scripts/architecture-baseline.json';
const SERVICES = 'src-server/services/';
const CODE_ROOT = /^(?:src-server|src-shared|src-ui|packages)\//;
const CODE = /\.[cm]?[jt]sx?$/;
const SHARED_OWNER = /^packages\/(?:shared|contracts)\//;
const HELPERS = {
  tokenEstimation:
    /^(?:estimate\w*Tokens|estimateTokenCount|roughTokenCount|countEstimatedTokens)$/i,
  pathNormalization:
    /^(?:normalize(?:Relative|Absolute|Posix|Windows|Fs|File)?Path|normalizedRelativePath)$/i,
  hashing:
    /^(?:hash|hashString|sha256(?:Hex)?|hashSha256|fnv1aHash|stableHash)$/i,
  truncation:
    /^truncate(?:Utf8|Bytes|String|Text|OneLine|Display|JsonString)?$/i,
};
const HTML_SINK = /^(?:innerHTML|dangerouslySetInnerHTML)$/;
const ASSET_ATTRIBUTE = /^(?:src|srcSet|srcset|poster|data|xlinkHref)$/;
const ASSET_HREF_TAG = /^(?:link|use|image)$/;
const URL = /(?:https?:)?\/\/[a-z0-9][^"'()\s,<>]*/gi;

function add(counts, key) {
  counts[key] = (counts[key] ?? 0) + 1;
}

function addUrls(counts, path, text) {
  // A `data:` URI is inline content, not a fetch: an inline SVG's `xmlns`
  // names a namespace and loads nothing, so it is never an external asset.
  if (/^\s*["']?\s*data:/i.test(text)) return;
  for (const [url] of text.matchAll(URL)) add(counts, `${path} ${url}`);
}

function scanCode(path, text, counts) {
  const ui = path.startsWith('src-ui/');
  const source = ts.createSourceFile(
    path,
    text,
    {
      languageVersion: ts.ScriptTarget.Latest,
      jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
    },
    ui,
  );
  function visit(node) {
    if (
      ts.isFunctionDeclaration(node) ||
      (ts.isVariableDeclaration(node) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) ||
          ts.isFunctionExpression(node.initializer)))
    ) {
      const name = node.name?.getText(source) ?? '';
      for (const [family, pattern] of Object.entries(HELPERS)) {
        if (pattern.test(name)) add(counts.coreHelpers, `${family} ${path}`);
      }
    }
    if (
      ui &&
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const { left } = node;
      if (
        (ts.isPropertyAccessExpression(left) &&
          left.name.text === 'innerHTML') ||
        (ts.isElementAccessExpression(left) &&
          ts.isStringLiteralLike(left.argumentExpression) &&
          left.argumentExpression.text === 'innerHTML')
      )
        add(counts.htmlSinks, path);
    }
    if (
      ui &&
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) &&
      node.name.text === 'dangerouslySetInnerHTML'
    )
      add(counts.htmlSinks, path);
    if (ui && ts.isJsxAttribute(node)) {
      const name = node.name.getText(source);
      if (HTML_SINK.test(name)) add(counts.htmlSinks, path);
      const tag = node.parent.parent.tagName.getText(source);
      const value = node.initializer;
      const literal =
        value && ts.isJsxExpression(value) ? value.expression : value;
      if (
        literal &&
        ts.isStringLiteralLike(literal) &&
        (ASSET_ATTRIBUTE.test(name) ||
          (name === 'href' && ASSET_HREF_TAG.test(tag)))
      )
        addUrls(counts.externalAssetUrls, path, literal.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function scanAsset(path, text, counts) {
  if (/\.(?:css|scss)$/i.test(path)) {
    const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of css.matchAll(
      /\burl\s*\(\s*([^)]*)\)|@import\s+(["'][^"']*["'])/gi,
    ))
      addUrls(counts, path, match[1] ?? match[2]);
  } else {
    const markup = text.replace(/<!--[\s\S]*?-->/g, '');
    for (const match of markup.matchAll(
      /(?:^|\s)(?:src|srcset|href|poster|data|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    ))
      addUrls(counts, path, match[1] ?? match[2] ?? match[3]);
    for (const [, value] of markup.matchAll(/\burl\s*\(\s*([^)]*)\)/gi))
      addUrls(counts, path, value);
  }
}

const HELPER_CANDIDATE =
  /\b(?:estimate\w*Tokens|estimateTokenCount|roughTokenCount|countEstimatedTokens|normalize(?:Relative|Absolute|Posix|Windows|Fs|File)?Path|normalizedRelativePath|hash|hashString|sha256(?:Hex)?|hashSha256|fnv1aHash|stableHash|truncate(?:Utf8|Bytes|String|Text|OneLine|Display|JsonString)?)\b/i;
const UI_SINK_CANDIDATE = /innerHTML|dangerouslySetInnerHTML|\\[ux]/i;
const UI_JSX_CODE = /\.(?:tsx|jsx|[cm]?js)$/;
const UI_ASSET_URL_CANDIDATE = /\/\/[a-z0-9]|\\[ux]/i;
const UI_JSX_ASSET_ATTR =
  /\b(?:src|srcSet|srcset|poster|data|xlinkHref|href)\s*(?:=|\/[*/])/i;
const UI_ASSET_FILE = /\.(?:css|scss|html|svg)$/i;

function needsCodeScan(path, text) {
  if (HELPER_CANDIDATE.test(text)) return true;
  if (!path.startsWith('src-ui/')) return false;
  if (UI_SINK_CANDIDATE.test(text)) return true;
  return (
    UI_JSX_CODE.test(path) &&
    UI_ASSET_URL_CANDIDATE.test(text) &&
    UI_JSX_ASSET_ATTR.test(text)
  );
}

function scan(files, read) {
  const { sources } = readModuleMap(process.cwd(), read);
  const services = moduleOwnership(files, sources, [SERVICES]);
  if (!services.scanned)
    throw new Error('No server service directories found.');
  const leafRows = [
    ...sources
      .get(MODULE_MAP_INDEX)
      .matchAll(/^\| \x60(src-server\/services\/[a-z0-9-]+)\/\x60 \|/gm),
  ].map(([, path]) => path);
  const unowned = new Set([
    ...leafRows,
    ...services.findings.map(({ path }) => path),
  ]);
  const counts = {
    coreHelpers: Object.create(null),
    htmlSinks: Object.create(null),
    externalAssetUrls: Object.create(null),
    unownedServices: Object.fromEntries([...unowned].map((path) => [path, 1])),
  };
  for (const path of files) {
    if (!CODE_ROOT.test(path) || isTestPath(path)) continue;
    if (
      CODE.test(path) &&
      !path.endsWith('.d.ts') &&
      !SHARED_OWNER.test(path)
    ) {
      const text = read(path);
      if (needsCodeScan(path, text)) scanCode(path, text, counts);
    } else if (path.startsWith('src-ui/') && UI_ASSET_FILE.test(path)) {
      const text = read(path);
      if (UI_ASSET_URL_CANDIDATE.test(text))
        scanAsset(path, text, counts.externalAssetUrls);
    }
  }
  return Object.fromEntries(
    Object.entries(counts).map(([category, found]) => [
      category,
      Object.fromEntries(
        Object.entries(found).sort(([a], [b]) => a.localeCompare(b, 'en')),
      ),
    ]),
  );
}

function main() {
  const args = process.argv.slice(2);
  const update = args.length === 1 && args[0] === '--update';
  if (args.length && !update)
    throw new Error('Usage: architecture-ratchet.mjs [--update]');
  const read = (path) => readFileSync(path, 'utf8');
  const baseline = JSON.parse(read(BASELINE));
  const counts = scan(trackedFiles(process.cwd()), read);
  if (
    JSON.stringify(Object.keys(baseline).sort()) !==
    JSON.stringify(Object.keys(counts).sort())
  )
    throw new Error('Invalid architecture baseline categories.');

  const regressions = [];
  for (const [category, found] of Object.entries(counts)) {
    const ceiling = baseline[category];
    if (
      !ceiling ||
      Array.isArray(ceiling) ||
      typeof ceiling !== 'object' ||
      Object.values(ceiling).some((n) => !Number.isSafeInteger(n) || n < 1)
    )
      throw new Error(`Invalid architecture baseline category: ${category}`);
    for (const [key, count] of Object.entries(found)) {
      const max = Object.hasOwn(ceiling, key) ? ceiling[key] : 0;
      if (count > max)
        regressions.push(`${category}: ${key} (${count} > ${max})`);
    }
  }
  if (regressions.length)
    throw new Error(`Architecture ratchet grew:\n${regressions.join('\n')}`);
  if (update) writeFileSync(BASELINE, `${JSON.stringify(counts, null, 2)}\n`);
  for (const [category, found] of Object.entries(counts))
    console.log(
      category +
        ': ' +
        Object.values(found).reduce((sum, count) => sum + count, 0),
    );
}

if (invokedDirectly(import.meta.url)) main();
