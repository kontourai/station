import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { STATION_SERVER_EXTERNALS } from './server-build-config.mjs';

export const DESKTOP_SERVER_RUNTIME_PACKAGES = STATION_SERVER_EXTERNALS;
/**
 * A single MSI CAB cannot hold more than 65,535 files: WiX fails the build
 * with LGHT0306 at that ceiling, and the bundler reports only `failed to run
 * light.exe` (station#2424). The file budget must therefore sit BELOW the
 * ceiling, not above it — at 80,000 this gate stayed green while the tree
 * grew to 68,828 files and Windows packaging became impossible.
 * @type {Readonly<{ maxBytes: number, maxFiles: number }>}
 */
export const DESKTOP_SERVER_RUNTIME_BUDGET = Object.freeze({
  // 640 MiB: the Claude Agent SDK's bundled Linux binary grew from 326 MB
  // (0.3.322) to 380 MB (0.3.331), taking the staged runtime to ~591 MB.
  // Raised on the maintainer's decision (#5802), with headroom for one more
  // engine-binary step; a larger jump should be pruned or reviewed again.
  maxBytes: 640 * 1024 * 1024,
  // Below the 65,535 ceiling with room for the files this budget does not
  // count — the app binary, dist-server, schemas/ and icons all land in the
  // same CAB. Note this binds macOS/Linux staging to a Windows constraint;
  // one staged tree serves every platform, so a future non-Windows bundle
  // that legitimately exceeds it would fail for a Windows reason.
  maxFiles: 30_000,
});
const OPTIONAL_DESKTOP_SERVER_RUNTIME_PACKAGES = new Set(['fsevents']);
export const WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR =
  'dist-desktop-wix-resources';
export const WINDOWS_DESKTOP_RUNTIME_TAURI_CONFIG = 'tauri-config.json';
const WINDOWS_INSTALL_ROOT_MIN_LENGTH = 45;

function readPackage(packageRoot) {
  return JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
}

/**
 * The package a declared dependency installs. An npm alias
 * (`"zod-from-json-schema-v3": "npm:zod-from-json-schema@^0.0.5"`) installs
 * under the alias directory but keeps the real name in its package.json, so
 * the identity to verify comes from the declaring package's own spec rather
 * than from a list of known aliases.
 */
function declaredPackageName(dependencyName, spec) {
  if (typeof spec !== 'string' || !spec.startsWith('npm:'))
    return dependencyName;
  const target = spec.slice('npm:'.length);
  const versionAt = target.indexOf('@', target.startsWith('@') ? 1 : 0);
  const name = versionAt === -1 ? target : target.slice(0, versionAt);
  if (!/^(?:@[^/@\s]+\/)?[^/@\s]+$/.test(name)) {
    throw new Error(
      `Dependency ${dependencyName} declares an unreadable npm alias: ${spec}`,
    );
  }
  return name;
}

function resolvePackageRoot(
  packageName,
  fromRoot,
  expectedName = packageName,
  work,
) {
  if (work) work.resolutionCalls += 1;
  let current = realpathSync(fromRoot);
  while (true) {
    if (work) work.resolutionCandidates += 1;
    const candidate = join(current, 'node_modules', ...packageName.split('/'));
    const manifest = join(candidate, 'package.json');
    if (existsSync(manifest)) {
      const packageRoot = realpathSync(candidate);
      if (readPackage(packageRoot).name === expectedName) return packageRoot;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(
    expectedName === packageName
      ? `Could not locate installed package ${packageName}`
      : `Could not locate installed package ${packageName} (alias of ${expectedName})`,
  );
}

function declaredDependencySpecs(pkg) {
  const specs = {
    ...pkg.dependencies,
    ...pkg.optionalDependencies,
  };
  for (const [name, version] of Object.entries(pkg.peerDependencies ?? {})) {
    if (pkg.peerDependenciesMeta?.[name]?.optional) continue;
    specs[name] = version;
  }
  return specs;
}

/** The installed runtime dependencies of a package, as `[name, realName]`. */
function installedRuntimeDependencies(pkg, packageRoot, work) {
  const excluded = new Set(
    RUNTIME_DEPENDENCY_EXCLUSIONS.filter(
      (rule) => rule.package === pkg.name,
    ).map((rule) => rule.dependency),
  );
  const dependencies = [];
  for (const [name, spec] of Object.entries(declaredDependencySpecs(pkg))) {
    if (excluded.has(name)) continue;
    const realName = declaredPackageName(name, spec);
    try {
      resolvePackageRoot(name, packageRoot, realName, work);
    } catch {
      if (pkg.optionalDependencies?.[name]) continue;
      throw new Error(
        `Runtime dependency ${name} required by ${pkg.name} is not installed`,
      );
    }
    dependencies.push([name, realName]);
  }
  return dependencies;
}

function targetPackageRoot(
  packageName,
  sourceRoot,
  parentTargetRoot,
  outputRoot,
  planned,
  resolutions,
) {
  const candidates = [];
  let target;
  let current = parentTargetRoot;
  while (true) {
    if (current === outputRoot || planned.has(current)) {
      const candidate = join(current, 'node_modules', packageName);
      const visible = planned.get(candidate);
      const required = resolutions.get(candidate);
      if (visible) {
        if (visible === sourceRoot) target = candidate;
        break;
      }
      if (required && required !== sourceRoot) break;
      candidates.push(candidate);
    }
    if (current === outputRoot) break;
    current = dirname(current);
  }
  target ??= candidates.at(-1);
  if (!target) {
    throw new Error(
      `Cannot preserve runtime dependency ${packageName} from ${parentTargetRoot}`,
    );
  }
  for (const candidate of candidates) resolutions.set(candidate, sourceRoot);
  return target;
}

function planRuntimePackages(packageNames, projectRoot, outputRoot, work) {
  outputRoot = resolve(outputRoot);
  const planned = new Map();
  const resolutions = new Map();
  const queue = [];
  const add = (target, source) => {
    const existing = planned.get(target);
    if (existing === source) return;
    if (existing)
      throw new Error(
        `Conflicting runtime packages at ${target}: ${existing} and ${source}`,
      );
    planned.set(target, source);
    queue.push({ target, source });
  };
  // Root imports must retain the versions selected by the server, regardless
  // of which transitive dependency happens to be traversed first.
  // A root import may itself be an alias the project declares.
  const projectManifest = join(projectRoot, 'package.json');
  const projectSpecs = existsSync(projectManifest)
    ? declaredDependencySpecs(readPackage(projectRoot))
    : {};
  for (const name of packageNames) {
    let source;
    try {
      source = resolvePackageRoot(
        name,
        projectRoot,
        declaredPackageName(name, projectSpecs[name]),
        work,
      );
    } catch (error) {
      if (OPTIONAL_DESKTOP_SERVER_RUNTIME_PACKAGES.has(name)) continue;
      throw error;
    }
    add(join(outputRoot, 'node_modules', name), source);
  }
  for (let index = 0; index < queue.length; index += 1) {
    const { target, source } = queue[index];
    // Reserve all siblings before visiting their descendants. Otherwise a
    // later sibling can silently shadow a dependency already hoisted for a child.
    for (const [name, realName] of installedRuntimeDependencies(
      readPackage(source),
      source,
      work,
    )) {
      if (work) work.dependencyEdges += 1;
      const dependency = resolvePackageRoot(name, source, realName, work);
      add(
        targetPackageRoot(
          name,
          dependency,
          target,
          outputRoot,
          planned,
          resolutions,
        ),
        dependency,
      );
    }
  }
  return planned;
}

/**
 * Build-time artifacts the packaged Node runtime never reads: TypeScript
 * declarations and source maps (nothing here runs with
 * `--enable-source-maps`). At the time of the station#2424 break these were
 * 30,698 of the staged tree's 68,828 files, which is what pushed Windows
 * packaging past the CAB ceiling above.
 *
 * Markdown is deliberately NOT pruned, though it was ~3,100 files of that
 * same tree. In this dependency closure it is load-bearing data, not
 * documentation: `@kontourai/flow-agents` ships its canonical skills as
 * `skills/<name>/SKILL.md` (plus the kit skill trees, `POWER.md` files and
 * the prompt markdown), and Station's `resolveCanonicalSkillSources` requires
 * those exact files to exist — its `hasSkillFolders` drops a source whose
 * SKILL.md is missing, fail-open and unlogged, so pruning them silently
 * emptied the flow-agents-contributed skills from the packaged app on every
 * platform (Station's own skills were unaffected) while dev runs, against an
 * unpruned node_modules, stayed correct. `LICENSE.md` is also `.md`, and MIT
 * text must accompany redistribution.
 */
export const NON_RUNTIME_ARTIFACT = /(?:\.d\.[cm]?ts|\.map|\.pdb)$/i;
// `.pdb` is Windows debug-symbol data read only by a debugger, never by the
// loader: node-pty ships one beside every Windows binary (~27 MB per arch).

const SEMANTIC_CONVENTIONS_NODE_EXPORTS = Object.freeze({
  '.': './build/src/index.js',
  './incubating': './build/src/index-incubating.js',
});
const SEMANTIC_CONVENTIONS_BUNDLER_CONDITIONS = new Set([
  'esnext',
  'module',
  'types',
  'default',
]);

function hasReviewedSemanticConventionNodeExports(pkg) {
  const exports = pkg.exports ?? {};
  return (
    pkg.main === 'build/src/index.js' &&
    (!pkg.type || pkg.type === 'commonjs') &&
    Object.keys(exports).length === 2 &&
    Object.entries(exports).every(
      ([subpath, conditions]) =>
        Object.hasOwn(SEMANTIC_CONVENTIONS_NODE_EXPORTS, subpath) &&
        conditions?.default === SEMANTIC_CONVENTIONS_NODE_EXPORTS[subpath] &&
        Object.keys(conditions).every((condition) =>
          SEMANTIC_CONVENTIONS_BUNDLER_CONDITIONS.has(condition),
        ),
    )
  );
}

/**
 * Package-scoped subtrees the packaged server never reads (#2694). Each rule
 * names one package and the top-level entries of it that are dropped; the
 * target is the platform/arch the tree is staged for (the staging host unless
 * a caller says otherwise).
 *
 * - node-pty's loader (lib/utils.js `loadNativeModule`) tries `build/Release`,
 *   `build/Debug`, then exactly `prebuilds/${process.platform}-${process.arch}`,
 *   and Station's spawn-helper chmod (src-server/adapters/node-pty-adapter.ts)
 *   probes only that same directory. Release packages ship pinned Node, but
 *   desktop debug builds select Node from the login PATH. Its architecture can
 *   differ from the staging host's, so keep every prebuild for the target OS
 *   and omit only other operating systems.
 * - RxJS's published exports choose dist/cjs under Node for both import and
 *   require, including internal/* and testing. Keep that shared identity and
 *   package metadata/licenses; omit browser distributions and TypeScript input.
 * - OTLP transformer's Node entry is build/src/index.js for both import and
 *   require. Its build/esm and build/esnext trees are alternate bundler
 *   distributions, including duplicate generated protobuf code. Keep the
 *   Node implementation, package metadata and license; omit those variants.
 * - Semantic conventions' stable and incubating exports likewise choose
 *   build/src under normal Node import and require. Only prune its bundler
 *   distributions while the manifest retains the reviewed default targets
 *   and conditions; a new Node import/require condition keeps every variant.
 * - The Windows managed policy and macOS Project Library load koffi on first
 *   use. Keep `src/`: the public
 *   entrypoint loads JavaScript from it. `vendor/` and `doc/` are build inputs
 *   and documentation, never loaded at runtime. The
 *   runtime binary comes from `lib/native` or the `@koromix/koffi-<os>-<arch>`
 *   package. On Linux nothing requires it, so koffi and its
 *   platform package keep only their metadata and license there.
 * - flow-agents 9.14 ships its per-harness install bundles as one pack,
 *   `bundles/flow-agents-bundles.pack` (~7 MB). Only its own CLI reads it:
 *   `lib/bundle-store` expands it for `init`, `kit activate` and `workflow
 *   doctor`, and `scripts/install-codex-home.sh` for a Codex home install.
 *   Station imports none of those entrypoints and spawns no flow-agents CLI;
 *   `bundle-store` is only loaded (inert) through the root index. Without the
 *   pack, `resolveBundle` returns null and those commands report it.
 */
export const RUNTIME_PACKAGE_PRUNE_RULES = Object.freeze([
  Object.freeze({
    id: 'domino-test-fixtures',
    package: '@mixmark-io/domino',
    appliesTo: (pkg) => pkg.main === './lib' && !pkg.exports,
    excludes: (segments) => segments[0] === 'test',
  }),
  Object.freeze({
    id: 'telemetry-node-distributions',
    package: '*',
    // Node selects main for these packages. A new export map needs review.
    appliesTo: (pkg) =>
      !pkg.exports &&
      !pkg.imports &&
      ['build/src/index.js', 'build/src/index-shim.js'].includes(pkg.main) &&
      [
        'core',
        'resources',
        'sdk-metrics',
        'sdk-logs',
        'sdk-trace',
        'sdk-trace-base',
        'sdk-trace-node',
        'context-async-hooks',
        'api-logs',
        'instrumentation',
        'instrumentation-pino',
        'exporter-logs-otlp-http',
        'exporter-trace-otlp-http',
      ].some((name) => pkg.name === `@opentelemetry/${name}`),
    excludes: (segments) =>
      segments[0] === 'build' && ['esm', 'esnext'].includes(segments[1]),
  }),
  Object.freeze({
    id: 'compiled-sdk-development-sources',
    package: '*',
    excludes: (segments, _target, packageName) =>
      (packageName === 'zod' ||
        packageName === 'ai' ||
        packageName === 'openai' ||
        packageName === '@anthropic-ai/sdk' ||
        packageName.startsWith('@ai-sdk/')) &&
      (segments[0] === 'src' ||
        segments[0] === 'docs' ||
        /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(segments.at(-1))),
  }),
  Object.freeze({
    id: 'cedar-node-runtime-only',
    package: '@cedar-policy/cedar-wasm',
    excludes: (segments) => ['esm', 'web'].includes(segments[0]),
  }),
  Object.freeze({
    id: 'rxjs-node-runtime-only',
    package: 'rxjs',
    excludes: (segments) =>
      segments[0] === 'src' ||
      (segments[0] === 'dist' &&
        ['esm', 'esm5', 'bundles'].includes(segments[1])),
  }),
  Object.freeze({
    id: 'otlp-transformer-node-runtime-only',
    package: '@opentelemetry/otlp-transformer',
    excludes: (segments) =>
      segments[0] === 'build' && ['esm', 'esnext'].includes(segments[1]),
  }),
  Object.freeze({
    id: 'semantic-conventions-node-runtime-only',
    package: '@opentelemetry/semantic-conventions',
    appliesTo: hasReviewedSemanticConventionNodeExports,
    excludes: (segments) =>
      segments[0] === 'build' && ['esm', 'esnext'].includes(segments[1]),
  }),
  Object.freeze({
    id: 'node-pty-foreign-prebuilds',
    package: 'node-pty',
    excludes: (segments, target) =>
      segments[0] === 'prebuilds' &&
      segments.length > 1 &&
      !segments[1].startsWith(`${target.platform}-`),
  }),
  Object.freeze({
    id: 'koffi-build-sources',
    package: 'koffi',
    excludes: (segments) => ['vendor', 'doc'].includes(segments[0]),
  }),
  Object.freeze({
    id: 'flow-agents-harness-bundle-pack',
    package: '@kontourai/flow-agents',
    excludes: (segments) =>
      segments.length === 2 &&
      segments[0] === 'bundles' &&
      segments[1] === 'flow-agents-bundles.pack',
  }),
  Object.freeze({
    id: 'koffi-linux-licenses',
    package: '*',
    excludes: (segments, target, packageName) =>
      target.platform === 'linux' &&
      (packageName === 'koffi' || packageName.startsWith('@koromix/koffi-')) &&
      !/^(?:package\.json|LICENSE(?:\.txt|\.md)?)$/i.test(segments.join('/')),
  }),
]);

/**
 * Dependency edges the stager does not follow (#2694). flow-agents depends
 * on esbuild only for `build-universal-bundles` and its own build scripts,
 * which regenerate per-harness `dist/` bundles the published package no longer
 * ships (9.14 dropped `dist/`, `src/` and `evals/`, retiring the prune rules
 * that removed them); its runtime modules are written to load without it
 * ("unavailable in a stripped install", lib/local-artifact-root).
 * The edge pinned a second, nested esbuild (~21 MB) beside the root copy
 * Station itself externalizes, which stays staged, so a stray import still
 * resolves by ordinary node_modules lookup.
 */
export const RUNTIME_DEPENDENCY_EXCLUSIONS = Object.freeze([
  Object.freeze({
    id: 'flow-agents-bundle-builder-esbuild',
    package: '@kontourai/flow-agents',
    dependency: 'esbuild',
  }),
]);

function packageCopyOptions(sourceRoot, target, work) {
  const pkg = readPackage(sourceRoot);
  const packageName = pkg.name;
  const rules = RUNTIME_PACKAGE_PRUNE_RULES.filter(
    (rule) =>
      (rule.package === packageName || rule.package === '*') &&
      (!rule.appliesTo || rule.appliesTo(pkg)),
  );
  return {
    recursive: true,
    dereference: true,
    filter: (source) => {
      const segments = relative(sourceRoot, source).split(sep);
      if (work) {
        work.filterEntries += 1;
        work.lastCopyEntry = source;
      }
      if (segments.length === 1 && segments[0] === '') return true;
      if (
        segments.includes('node_modules') ||
        rules.some((rule) => rule.excludes(segments, target, packageName))
      ) {
        if (work) work.filterRejected += 1;
        return false;
      }
      // Match files only: a directory whose name ends in one of these
      // extensions would otherwise drop everything beneath it.
      const included =
        !NON_RUNTIME_ARTIFACT.test(source) || lstatSync(source).isDirectory();
      if (work && !included) work.filterRejected += 1;
      return included;
    },
  };
}

/** Keep full source maps in the build output, outside the installed payload. */
export function stageDesktopServerBundle(projectRoot, outputRoot) {
  const destination = join(outputRoot, 'dist-server');
  cpSync(join(projectRoot, 'dist-server'), destination, {
    recursive: true,
    filter: (source) =>
      !NON_RUNTIME_ARTIFACT.test(source) || lstatSync(source).isDirectory(),
  });
  // The server and registry bridge ship as ESM .js files. Without a local
  // package scope Node can try to read a manifest outside the app sandbox.
  writeFileSync(join(destination, 'package.json'), '{"type":"module"}\n', {
    flag: 'wx',
  });
}

function stageWindowsWixPackage(
  sourceRoot,
  targetPackageRootPath,
  outputRoot,
  windowsWixResources,
  target,
  work,
) {
  // One alias per node_modules directory, not per package. The Tauri CLI hands
  // this whole list to WiX in one environment variable, and the MSI check failed
  // in tests once that variable got close to 32,767 characters.
  const installed = relative(outputRoot, targetPackageRootPath).split(sep);
  const packageStart = installed.lastIndexOf('node_modules') + 1;
  const modules = installed.slice(0, packageStart).join('/');
  const { aliases } = windowsWixResources;
  let aliasRoot = aliases.get(modules);
  if (!aliasRoot) {
    aliasRoot = join(
      windowsWixResources.root,
      `modules-${String(aliases.size).padStart(4, '0')}`,
    );
    aliases.set(modules, aliasRoot);
  }
  const destination = join(aliasRoot, ...installed.slice(packageStart));
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(sourceRoot, destination, packageCopyOptions(sourceRoot, target, work));
  if (work) work.wixCopies += 1;
}

function writeWindowsWixTauriConfig(
  windowsTauriConfigRoot,
  windowsWixResources,
  maxInstallRootLength,
) {
  const resources = {
    // JSON merge-patch removes the ordinary deep runtime resource entry from
    // tauri.windows.conf.json. Each alias restores its install destination
    // with a shallow source path that WiX 3.14 can bind.
    '../dist-desktop-runtime/node_modules': null,
  };
  for (const [target, aliasRoot] of windowsWixResources.aliases) {
    const source = relative(windowsTauriConfigRoot, aliasRoot)
      .split(sep)
      .join('/');
    resources[source] = target;
  }
  const configPath = join(
    windowsWixResources.root,
    WINDOWS_DESKTOP_RUNTIME_TAURI_CONFIG,
  );
  writeFileSync(
    join(windowsWixResources.root, 'installer-path-budget.nsh'),
    `!define STATION_WINDOWS_MAX_INSTALL_ROOT ${maxInstallRootLength}\n`,
  );
  writeFileSync(
    configPath,
    `${JSON.stringify(
      {
        // The build wrapper stages these resources before invoking the Tauri
        // CLI with `--config` pointing at this file, so the normal platform
        // command must not restage them.
        build: { beforeBuildCommand: '' },
        bundle: { resources },
      },
      null,
      2,
    )}\n`,
  );
  return configPath;
}

export function inspectDesktopServerRuntime(
  runtimeRoot,
  budget = DESKTOP_SERVER_RUNTIME_BUDGET,
  platform = process.platform,
  work,
) {
  let bytes = 0;
  let files = 0;
  let maxInstallRootLength = 259;
  const pending = [join(runtimeRoot, 'node_modules')];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || !existsSync(current)) continue;
    if (work) work.inspectedDirectories += 1;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const entryPath = join(current, entry.name);
      if (platform === 'win32') {
        maxInstallRootLength = windowsInstallRootLimit(
          maxInstallRootLength,
          relative(runtimeRoot, entryPath),
          entry.isDirectory(),
        );
      }
      if (entry.isDirectory()) {
        pending.push(entryPath);
        continue;
      }
      files += 1;
      const size = lstatSync(entryPath).size;
      bytes += size;
      if (work) {
        work.inspectedFiles += 1;
        work.inspectedBytes += size;
      }
    }
  }
  if (bytes > budget.maxBytes || files > budget.maxFiles) {
    throw new Error(
      `Desktop server runtime exceeds its release budget: ${bytes} bytes/${files} files (maximum ${budget.maxBytes} bytes/${budget.maxFiles} files)`,
    );
  }
  return { bytes, files, maxInstallRootLength };
}

function windowsInstallRootLimit(currentLimit, installedPath, isDirectory) {
  const maximum = isDirectory ? 247 : 259;
  const limit = Math.min(currentLimit, maximum - 1 - installedPath.length);
  if (limit < WINDOWS_INSTALL_ROOT_MIN_LENGTH) {
    throw new Error(
      `Windows installer path exceeds MAX_PATH with a ${WINDOWS_INSTALL_ROOT_MIN_LENGTH}-character install root: ${installedPath} (maximum install root ${limit})`,
    );
  }
  return limit;
}

/** The longest file path WiX and NSIS can read without long-path support. */
const WINDOWS_SOURCE_FILE_MAX_LENGTH = 259;

export function finalizeWindowsDesktopResourcePaths({
  projectRoot,
  resourceRoot = join(projectRoot, WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR),
  // Tauri joins its config directory and a resource as written, so `..` counts.
  bundlerRoot = join(projectRoot, 'src-desktop'),
}) {
  const header = join(resourceRoot, 'installer-path-budget.nsh');
  rmSync(header, { force: true });
  const configRoot = join(projectRoot, 'src-desktop');
  const platformConfig = JSON.parse(
    readFileSync(join(configRoot, 'tauri.windows.conf.json'), 'utf8'),
  );
  const overlay = JSON.parse(
    readFileSync(
      join(resourceRoot, WINDOWS_DESKTOP_RUNTIME_TAURI_CONFIG),
      'utf8',
    ),
  );
  const resources = {
    ...platformConfig.bundle.resources,
    ...overlay.bundle.resources,
  };
  let maxInstallRootLength = 259;
  let maxSourceLength = 0;
  for (const [source, target] of Object.entries(resources)) {
    if (target === null) continue;
    const resourceSource = resolve(configRoot, source);
    const bundlerPrefix = `${bundlerRoot}/${source}`.length;
    const pending = [{ source: resourceSource, target }];
    while (pending.length > 0) {
      const current = pending.pop();
      const isDirectory = lstatSync(current.source).isDirectory();
      maxInstallRootLength = windowsInstallRootLimit(
        maxInstallRootLength,
        current.target,
        isDirectory,
      );
      if (isDirectory) {
        for (const entry of readdirSync(current.source)) {
          pending.push({
            source: join(current.source, entry),
            target: join(current.target, entry),
          });
        }
        continue;
      }
      const sourceLength =
        bundlerPrefix + current.source.length - resourceSource.length;
      if (sourceLength > WINDOWS_SOURCE_FILE_MAX_LENGTH) {
        throw new Error(
          `Windows installer source path has ${sourceLength} characters, more than ${WINDOWS_SOURCE_FILE_MAX_LENGTH}: ${current.target}. Build from a shorter directory`,
        );
      }
      maxSourceLength = Math.max(maxSourceLength, sourceLength);
    }
  }
  writeFileSync(
    header,
    `!define STATION_WINDOWS_MAX_INSTALL_ROOT ${maxInstallRootLength}\n`,
  );
  return { maxInstallRootLength, maxSourceLength };
}

export function stageDesktopServerRuntime({
  projectRoot = process.cwd(),
  outputRoot = resolve(projectRoot, 'dist-desktop-runtime'),
  packages = DESKTOP_SERVER_RUNTIME_PACKAGES,
  budget = DESKTOP_SERVER_RUNTIME_BUDGET,
  windowsWixResourceRoot,
  windowsTauriConfigRoot = resolve(projectRoot, 'src-desktop'),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const diagnostic = process.env.STATION_DESKTOP_BUILD_DIAGNOSTICS === '1';
  const startedAt = diagnostic ? performance.now() : 0;
  const work = diagnostic
    ? {
        resolutionCalls: 0,
        resolutionCandidates: 0,
        dependencyEdges: 0,
        plannedPackages: 0,
        uniqueSources: 0,
        runtimeCopies: 0,
        wixCopies: 0,
        filterEntries: 0,
        filterRejected: 0,
        inspectedDirectories: 0,
        inspectedFiles: 0,
        inspectedBytes: 0,
      }
    : undefined;
  const slowPackages = [];
  let currentPackage;
  const phase = (name, action) => {
    if (!diagnostic) return action();
    const phaseStartedAt = performance.now();
    const cpuStarted = process.cpuUsage();
    const before = { ...work };
    console.error(
      '[desktop-runtime stage]',
      JSON.stringify({
        phase: name,
        event: 'start',
        elapsedMs: Math.round(phaseStartedAt - startedAt),
      }),
    );
    let failure;
    try {
      return action();
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      const cpu = process.cpuUsage(cpuStarted);
      console.error(
        '[desktop-runtime stage]',
        JSON.stringify({
          phase: name,
          event: failure ? 'failed' : 'end',
          elapsedMs: Math.round(performance.now() - startedAt),
          durationMs: Math.round(performance.now() - phaseStartedAt),
          parentCpuMicros: cpu,
          work: Object.fromEntries(
            Object.entries(work)
              .filter(([, value]) => typeof value === 'number')
              .map(([key, value]) => [key, value - before[key]]),
          ),
          ...(name === 'copy' ? { slowPackages } : {}),
          ...(failure
            ? {
                error: {
                  message: failure.message,
                  code: failure.code,
                  syscall: failure.syscall,
                  path: failure.path,
                  dest: failure.dest,
                },
              }
            : {}),
          ...(failure && name === 'copy'
            ? { currentPackage, lastCopyEntry: work.lastCopyEntry }
            : {}),
        }),
      );
    }
  };
  const runtimeTarget = { platform, arch };
  const windowsWixResources = windowsWixResourceRoot
    ? { root: resolve(windowsWixResourceRoot), aliases: new Map() }
    : undefined;
  if (windowsWixResources?.root === resolve(outputRoot)) {
    throw new Error(
      'Windows WiX resource root must differ from runtime output',
    );
  }
  phase('prepare output', () => {
    rmSync(outputRoot, { recursive: true, force: true });
    if (windowsWixResources) {
      rmSync(windowsWixResources.root, { recursive: true, force: true });
      mkdirSync(windowsWixResources.root, { recursive: true });
    }
    mkdirSync(outputRoot, { recursive: true });
  });
  const planned = phase('planning', () => {
    const result = planRuntimePackages(packages, projectRoot, outputRoot, work);
    if (work) {
      work.plannedPackages = result.size;
      work.uniqueSources = new Set(result.values()).size;
    }
    return result;
  });
  phase('copy', () => {
    for (const [target, source] of planned) {
      const copyStartedAt = diagnostic ? performance.now() : 0;
      const entriesBefore = work?.filterEntries;
      currentPackage = diagnostic ? { source, target } : undefined;
      let completed = false;
      try {
        mkdirSync(dirname(target), { recursive: true });
        cpSync(source, target, packageCopyOptions(source, runtimeTarget, work));
        if (work) work.runtimeCopies += 1;
        if (windowsWixResources) {
          stageWindowsWixPackage(
            source,
            target,
            outputRoot,
            windowsWixResources,
            runtimeTarget,
            work,
          );
        }
        completed = true;
      } finally {
        if (diagnostic) {
          slowPackages.push({
            ...currentPackage,
            durationMs: Math.round(performance.now() - copyStartedAt),
            filterEntries: work.filterEntries - entriesBefore,
            completed,
          });
          slowPackages.sort(
            (left, right) => right.durationMs - left.durationMs,
          );
          if (slowPackages.length > 10) slowPackages.pop();
        }
      }
    }
  });
  const { maxInstallRootLength } = phase('inspection', () =>
    inspectDesktopServerRuntime(outputRoot, budget, platform, work),
  );
  if (windowsWixResources) {
    writeWindowsWixTauriConfig(
      windowsTauriConfigRoot,
      windowsWixResources,
      maxInstallRootLength,
    );
  }
  return outputRoot;
}
