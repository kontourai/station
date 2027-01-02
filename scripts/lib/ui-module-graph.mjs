// The UI's module import graph, computed from source with TypeScript's own
// parser and module resolver (the `src-ui/tsconfig.json` compiler options, so
// `@/` and the `@kontourai/*` path mappings resolve exactly as the type
// checker resolves them). Gallery coverage routing (`gate:for`) asks this
// graph which modules a screen's entry modules load; it never matches paths
// by substring.
//
// Edges kept: value imports and re-exports (`import type`/`export type` carry
// no runtime module), side-effect imports (`import './x.css'`), dynamic
// `import('literal')`, and CSS `@import`. Edges that leave the repository or
// land in `node_modules` are dropped: they are not files a change here edits.
// `import.meta.glob` and computed `import(expr)` are not modelled, so a
// module reached only through them reads as unreached.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
// The classic compiler API; `typescript` itself is the native 7.x compiler.
import ts from 'typescript-api';

const CSS_IMPORT = /@import\s+(?:url\(\s*)?["']([^"']+)["']/g;
const HTML_ENTRY =
  /<(?:script\b[^>]*\btype="module"[^>]*\bsrc|link\b[^>]*\brel="stylesheet"[^>]*\bhref)="([^"]+)"/g;

function toRepoPath(rootDir, absolutePath) {
  const rel = relative(rootDir, absolutePath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  const portable = rel.split(sep).join('/');
  if (portable.split('/').includes('node_modules')) return null;
  return portable;
}

function readCompilerOptions(rootDir) {
  const configPath = join(rootDir, 'src-ui', 'tsconfig.json');
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error)
    throw new Error(
      `ui-module-graph: cannot read ${configPath}: ${ts.flattenDiagnosticMessageText(read.error.messageText, '\n')}`,
    );
  return ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(configPath))
    .options;
}

function moduleSpecifiers(absolutePath, text) {
  const staticSpecs = [];
  const dynamicSpecs = [];
  if (absolutePath.endsWith('.css')) {
    for (const match of text.matchAll(CSS_IMPORT)) staticSpecs.push(match[1]);
    return { staticSpecs, dynamicSpecs };
  }
  if (absolutePath.endsWith('.html')) {
    // Vite's HTML entry: root-relative module scripts and stylesheets resolve
    // against the HTML file's own directory (the Vite root).
    for (const match of text.matchAll(HTML_ENTRY))
      if (match[1].startsWith('/')) staticSpecs.push(`.${match[1]}`);
    return { staticSpecs, dynamicSpecs };
  }
  const source = ts.createSourceFile(
    absolutePath,
    text,
    {
      languageVersion: ts.ScriptTarget.Latest,
      jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
    },
    false,
    absolutePath.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const recordImportOrExport = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !node.importClause?.isTypeOnly
    ) {
      staticSpecs.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !node.isTypeOnly
    ) {
      staticSpecs.push(node.moduleSpecifier.text);
    }
  };
  // A comment may sit between `import` and its parenthesis.
  if (!/\bimport\s*(?:\(|\/[*/])/.test(text)) {
    for (const statement of source.statements) recordImportOrExport(statement);
    return { staticSpecs, dynamicSpecs };
  }
  const visit = (node) => {
    recordImportOrExport(node);
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      dynamicSpecs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { staticSpecs, dynamicSpecs };
}

/**
 * A lazily-parsed module graph rooted at `rootDir`. Paths in and out are
 * repo-relative with forward slashes.
 */
export function createUiModuleGraph(rootDir = process.cwd()) {
  const root = realpathSync(rootDir);
  const options = readCompilerOptions(root);
  const baseHost = ts.createCompilerHost(options);
  const fileExistsCache = new Map();
  const dirExistsCache = new Map();
  const readFileCache = new Map();
  const realpathCache = new Map();
  const cachedFileExists = (filePath) => {
    let result = fileExistsCache.get(filePath);
    if (result === undefined) {
      result = baseHost.fileExists(filePath);
      fileExistsCache.set(filePath, result);
    }
    return result;
  };
  const cachedDirectoryExists = baseHost.directoryExists
    ? (dirPath) => {
        let result = dirExistsCache.get(dirPath);
        if (result === undefined) {
          result = baseHost.directoryExists(dirPath);
          dirExistsCache.set(dirPath, result);
        }
        return result;
      }
    : undefined;
  const cachedReadFile = (filePath) => {
    if (readFileCache.has(filePath)) return readFileCache.get(filePath);
    const result = baseHost.readFile(filePath);
    readFileCache.set(filePath, result);
    return result;
  };
  const cachedRealpath = (filePath) => {
    let result = realpathCache.get(filePath);
    if (result === undefined) {
      result = realpathSync(filePath);
      realpathCache.set(filePath, result);
    }
    return result;
  };
  const host = {
    ...baseHost,
    fileExists: cachedFileExists,
    ...(cachedDirectoryExists
      ? { directoryExists: cachedDirectoryExists }
      : {}),
    readFile: cachedReadFile,
    ...(baseHost.realpath ? { realpath: cachedRealpath } : {}),
  };
  const moduleResolutionCache = ts.createModuleResolutionCache(
    root,
    (fileName) => host.getCanonicalFileName(fileName),
    options,
  );
  // Precompute tsconfig `paths` entries so bare non-workspace packages (react,
  // lucide-react, etc.) that resolve strictly into node_modules can be
  // short-circuited after the first check instead of repeatedly parsing their
  // package.json across hundreds of files.
  const pathPatterns = Object.keys(options.paths ?? {});
  const matchesTsPath = (spec) =>
    pathPatterns.some((pattern) => {
      const star = pattern.indexOf('*');
      if (star === -1) return spec === pattern;
      return (
        spec.startsWith(pattern.slice(0, star)) &&
        spec.endsWith(pattern.slice(star + 1))
      );
    });
  const barePackageName = (spec) => {
    if (spec.startsWith('@')) {
      const parts = spec.split('/');
      return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
    }
    return spec.split('/', 1)[0];
  };
  /** Bare package names proven to live only inside node_modules (outside repo source). */
  const externalPackages = new Map();
  const isExternalBarePackage = (spec) => {
    if (spec.startsWith('.') || spec.startsWith('/') || matchesTsPath(spec))
      return false;
    const pkg = barePackageName(spec);
    let external = externalPackages.get(pkg);
    if (external !== undefined) return external;
    const candidate = join(root, 'node_modules', pkg);
    if (existsSync(candidate)) {
      const real = cachedRealpath(candidate);
      external = toRepoPath(root, real) === null;
    } else {
      external = false;
    }
    externalPackages.set(pkg, external);
    return external;
  };
  const cache = new Map();

  const resolveSpecifier = (specifier, containingFile) => {
    // Vite's `?inline`, `?raw` and `?url` change how a file loads, not which.
    const spec = specifier.replace(/\?.*$/, '');
    if (spec.endsWith('.css')) {
      // TypeScript does not resolve stylesheet specifiers; apply the same
      // relative/`paths` rules it would, against the file system.
      let target = null;
      if (spec.startsWith('.')) target = resolve(dirname(containingFile), spec);
      else
        for (const [pattern, [mapped]] of Object.entries(options.paths ?? {}))
          if (pattern.endsWith('/*') && spec.startsWith(pattern.slice(0, -1)))
            target = resolve(
              options.pathsBasePath ?? root,
              mapped.slice(0, -1) + spec.slice(pattern.length - 1),
            );
      return target && cachedFileExists(target) ? cachedRealpath(target) : null;
    }
    if (isExternalBarePackage(spec)) return null;
    const resolved = ts.resolveModuleName(
      spec,
      containingFile,
      options,
      host,
      moduleResolutionCache,
    ).resolvedModule;
    // Workspace packages are symlinked into node_modules, so TypeScript may
    // call them external; their real path decides (toRepoPath drops the rest).
    if (!resolved || resolved.resolvedFileName.endsWith('.d.ts')) return null;
    return cachedRealpath(resolved.resolvedFileName);
  };

  /** @returns {{ static: string[], dynamic: string[] }} */
  const edges = (repoPath) => {
    const cached = cache.get(repoPath);
    if (cached) return cached;
    const absolutePath = join(root, repoPath);
    const text = readFileSync(absolutePath, 'utf8');
    const { staticSpecs, dynamicSpecs } = moduleSpecifiers(absolutePath, text);
    const toPaths = (specs) => [
      ...new Set(
        specs
          .map((spec) => resolveSpecifier(spec, absolutePath))
          .filter(Boolean)
          .map((target) => toRepoPath(root, target))
          .filter(Boolean),
      ),
    ];
    const result = {
      static: toPaths(staticSpecs),
      dynamic: toPaths(dynamicSpecs),
    };
    cache.set(repoPath, result);
    return result;
  };

  /**
   * Every module reachable from `entries`. `followDynamic: false` gives the
   * eagerly loaded set; `true` adds everything a lazy boundary can load.
   */
  const closure = (entries, { followDynamic }) => {
    const seen = new Set();
    const stack = [...entries];
    while (stack.length > 0) {
      const current = stack.pop();
      if (seen.has(current)) continue;
      if (!cache.has(current) && !existsSync(join(root, current)))
        throw new Error(`ui-module-graph: entry ${current} does not exist`);
      seen.add(current);
      const next = edges(current);
      stack.push(...next.static);
      if (followDynamic) stack.push(...next.dynamic);
    }
    return seen;
  };

  return { edges, closure };
}
