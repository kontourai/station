#!/usr/bin/env node
// Static architecture ratchet for #809. React features may only touch the
// Tauri SDK inside the dedicated native platform adapter. This keeps host
// detection, commands, and events out of feature code and makes the web
// fallback deterministic.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  assertScopeIsHonest,
  describeScope,
  listTrackedFilesUnder,
} from './lib/gate-scope.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

export const TAURI_CAPABILITY_MANIFEST =
  'src-desktop/capabilities/default.json';
export const TAURI_DESKTOP_ROOT = 'src-desktop';
export const TAURI_CAPABILITY_DIRECTORY = `${TAURI_DESKTOP_ROOT}/capabilities`;
// #3851: the desktop updater is native-owned. The webview reads its state and
// asks it to act through app commands; it holds no updater or process plugin
// authority, so nothing Tauri loads may grant either. The manifest that used
// to (#575) must not come back.
export const RETIRED_DESKTOP_UPDATER_CAPABILITY_MANIFEST =
  'src-desktop/capabilities/desktop-updater.json';
export const NATIVE_ONLY_PERMISSION_PREFIXES = ['updater:', 'process:'];
export const TAURI_BASE_CONFIG = 'src-desktop/tauri.conf.json';
const TAURI_WINDOWS_CONFIG = 'src-desktop/tauri.windows.conf.json';
export const TAURI_DESKTOP_CONFIGS = [
  'src-desktop/tauri.macos.conf.json',
  'src-desktop/tauri.nightly.conf.json',
  TAURI_WINDOWS_CONFIG,
  'src-desktop/tauri.linux.conf.json',
];
export const TAURI_APPIMAGE_CONFIG =
  'src-desktop/tauri.linux-appimage.conf.json';
export const TAURI_MOBILE_CONFIGS = [
  'src-desktop/tauri.android.conf.json',
  'src-desktop/tauri.ios.conf.json',
];
export const EXPECTED_DESKTOP_RESOURCES = {
  '../dist-desktop-runtime/dist-server': 'dist-server',
  '../dist-desktop-runtime/node_modules': 'node_modules',
  '../schemas': 'schemas',
  '../dist-desktop-runtime/examples': 'examples',
};
export const EXPECTED_APPIMAGE_RUNTIME_FILES = {
  'usr/share/Station/dist-server': '../dist-desktop-runtime/dist-server',
  'usr/share/Station/node_modules': '../dist-desktop-runtime/node_modules',
  'usr/share/Station/examples': '../dist-desktop-runtime/examples',
  'usr/share/Station/schemas': '../schemas',
};
export const EXPECTED_APPIMAGE_REMOVED_RESOURCES = {
  '../dist-desktop-runtime/dist-server': null,
  '../dist-desktop-runtime/node_modules': null,
  '../dist-desktop-runtime/examples': null,
  '../schemas': null,
};
export const EXPECTED_TAURI_PERMISSIONS = [
  // Read the configured local package name for Stable/Beta/Nightly/Dev shell
  // identity; it never reads remote Station branding.
  'core:app:allow-name',
  'core:event:allow-listen',
  'core:event:allow-unlisten',
  // The macOS overlay title bar draws window chrome in the webview: its
  // data-tauri-drag-region strips need window dragging plus the native
  // double-click-to-zoom behavior, and nothing else.
  'core:window:allow-start-dragging',
  'core:window:allow-internal-toggle-maximize',
  // Posting OS notifications. Station's delivery is web push, which needs
  // PushManager — absent in Android WebView — so without this the native app
  // cannot be notified of anything at all, including a device waiting to pair
  // (#910). The grant lets webview JavaScript raise a system notification;
  // that authority is bounded by the same CSP that already limits this webview
  // to Station's own bundled UI with no remote script origins.
  'notification:default',
  // Mobile haptic feedback (station#1954). Official Tauri plugin; webview may
  // only call the three discrete feedback commands Station uses — not vibrate
  // with arbitrary duration.
  'haptics:allow-impact-feedback',
  'haptics:allow-notification-feedback',
  'haptics:allow-selection-feedback',
  // Narrow channel-specific pairing association (station#1957). The default plugin ACL
  // permits reading launch URLs and subscribing to registered deep-link events;
  // application validation still accepts only one pairing payload and never
  // opens or navigates to an inbound URL.
  'deep-link:default',
];
export const EXPECTED_TAURI_CSP = {
  'default-src': "'none'",
  'script-src': "'self' 'wasm-unsafe-eval' station-plugin:",
  'style-src': "'self' 'unsafe-inline' station-plugin:",
  'connect-src': "'self' ipc: http://ipc.localhost http: https: ws: wss:",
  'font-src': "'self' data:",
  'img-src': "'self' asset: http://asset.localhost data: blob: http: https:",
  'media-src': "'self' asset: http://asset.localhost data: blob: http: https:",
  'frame-src': "'self' data: blob: http: https: station-html-reply:",
  'worker-src': "'self' blob:",
  'manifest-src': "'self'",
  'object-src': "'none'",
  'base-uri': "'none'",
  'frame-ancestors': "'none'",
  'form-action': "'self'",
};

export const TAURI_ADAPTER_FILES = new Set([
  'src-ui/src/platform/native/index.ts',
  'src-ui/src/platform/native/tauri.ts',
  // One reviewed lazy invoke boundary shared by native storage adapters.
  // Feature code still cannot import Tauri directly.
  'src-ui/src/platform/native/tauriInvoke.ts',
  // Narrow lazy app-identity read for channel-aware shell labels.
  'src-ui/src/platform/native/productName.ts',
  'src-ui/src/platform/native/desktopWindow.ts',
  // Converts installed bundle paths to the narrow host-authenticated protocol.
  'src-ui/src/platform/native/pluginBundleUrl.ts',
  // Stages a visual-reply document on the shell's station-html-reply: scheme
  // and builds its capability URL; the viewer imports only this seam.
  'src-ui/src/platform/native/htmlReplyStagedDocument.ts',
  // The one host-owned authenticated transport. It is intentionally the only
  // renderer module allowed to create a Tauri IPC channel for HTTP bytes.
  'src-ui/src/platform/native/authenticatedTransport.ts',
  'src-ui/src/platform/native/pairingTransport.ts',
  // Posts OS notifications; web push cannot reach the native shell at all.
  'src-ui/src/platform/native/notifier.ts',
  // Mobile haptics via the official Tauri plugin (station#1954).
  'src-ui/src/platform/native/haptics.ts',
]);
export const TAURI_NONCE_MARKER_PATTERN =
  /<script\s+data-station-csp-nonce(?:="")?\s+nonce="__TAURI_SCRIPT_NONCE__"\s*><\/script>/;

export const TAURI_IMPORT_PATTERN = /['"]@tauri-apps\/api(?:\/[^'"]+)?['"]/g;
export const NATIVE_GLOBAL_PATTERN = /(?:window\.)?__(?:TAURI|SHARE_TEXT)__/g;
// #3851: no renderer module, adapter files included, may reach the updater or
// process plugins; the native shell owns update and restart.
export const NATIVE_ONLY_PLUGIN_IMPORT_PATTERN =
  /['"]@tauri-apps\/plugin-(?:updater|process)(?:\/[^'"]+)?['"]/g;

function lineNumberAt(content, index) {
  return content.slice(0, index).split('\n').length;
}

function findingsForPattern(file, content, pattern, kind) {
  pattern.lastIndex = 0;
  const findings = [];
  let match = pattern.exec(content);
  while (match !== null) {
    findings.push({
      file,
      line: lineNumberAt(content, match.index),
      kind,
      snippet: match[0],
    });
    match = pattern.exec(content);
  }
  return findings;
}

export function findNativeBoundaryViolations(files, readFile) {
  const findings = [];
  for (const file of files) {
    const content = readFile(file);
    findings.push(
      ...findingsForPattern(
        file,
        content,
        NATIVE_ONLY_PLUGIN_IMPORT_PATTERN,
        'native-only plugin import',
      ),
    );
    if (TAURI_ADAPTER_FILES.has(file)) continue;
    findings.push(
      ...findingsForPattern(
        file,
        content,
        TAURI_IMPORT_PATTERN,
        'tauri import',
      ),
      ...findingsForPattern(
        file,
        content,
        NATIVE_GLOBAL_PATTERN,
        'native global',
      ),
    );
  }
  return findings;
}

export function findCapabilityManifestViolations(
  content,
  expectedPermissions = EXPECTED_TAURI_PERMISSIONS,
) {
  let manifest;
  try {
    manifest = JSON.parse(content);
  } catch {
    return ['Tauri capability manifest is not valid JSON'];
  }

  if (
    !Array.isArray(manifest.permissions) ||
    manifest.permissions.length !== expectedPermissions.length ||
    !expectedPermissions.every(
      (permission, index) => manifest.permissions[index] === permission,
    )
  ) {
    return [
      `Tauri JavaScript permissions must be exactly ${expectedPermissions.join(', ')}`,
    ];
  }
  return [];
}

function isNativeOnlyIdentifier(value) {
  return NATIVE_ONLY_PERMISSION_PREFIXES.some((prefix) =>
    value.startsWith(prefix),
  );
}

function collectStrings(value, out) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value))
    for (const item of value) collectStrings(item, out);
  else if (value && typeof value === 'object')
    for (const item of Object.values(value)) collectStrings(item, out);
  return out;
}

const TAURI_CONFIG_PATH = /(?:^|\/)tauri.*\.conf\.json$/i;

/**
 * The updater/process identifiers a JSON file Tauri loads could grant or
 * bundle. A capability or permission file is parsed and walked whole (a
 * capability, a list, a `{ "capabilities": [...] }` file, or a permission
 * set). A Tauri config is read only at `app.security.capabilities`, where
 * capabilities are inlined. Unparseable JSON is reported, not skipped.
 */
export function nativeOnlyIdentifiersIn(file, content) {
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { identifiers: [], unreadable: true };
  }
  const strings = collectStrings(
    TAURI_CONFIG_PATH.test(file)
      ? (parsed?.app?.security?.capabilities ?? [])
      : parsed,
    [],
  );
  return {
    identifiers: [...new Set(strings.map((value) => value.trim()))].filter(
      isNativeOnlyIdentifier,
    ),
    unreadable: false,
  };
}

/**
 * Any file Tauri loads that grants the webview updater or process
 * permissions, or defines an app permission set bundling them (#3851).
 * `files` is `[path, content]` pairs from {@link listTauriAclSources}; the
 * retired desktop-updater manifest is a violation by its presence alone.
 */
export function findNativeOnlyPermissionGrants(files) {
  const violations = [];
  for (const [file, content] of files) {
    if (/(?:^|\/)capabilities\/desktop-updater\.json$/.test(file)) {
      violations.push(
        `${file} must not exist: desktop updates are native-owned (#3851)`,
      );
    }
    // Tauri also loads TOML and JSON5. Station ships neither, and reading
    // them reliably needs a real parser this repository does not have, so
    // any other format is refused outright rather than lexed.
    if (!file.endsWith('.json')) {
      violations.push(
        `${file} must be JSON: capabilities, permissions and Tauri configs must be JSON so the boundary gate can parse them (#3851)`,
      );
      continue;
    }
    const { identifiers, unreadable } = nativeOnlyIdentifiersIn(file, content);
    if (unreadable) violations.push(`${file} is not valid JSON`);
    for (const identifier of identifiers) {
      violations.push(
        `${file} grants ${identifier}; the webview holds no updater or process authority (#3851)`,
      );
    }
  }
  return violations;
}

function walkFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? walkFiles(path) : [path];
  });
}

const TAURI_CONFIG_FILE = /^(?:tauri.*\.conf\.json5?|Tauri.*\.toml)$/i;

/**
 * Everything Tauri reads ACL entries from under a desktop root: every file
 * under `capabilities/` (Tauri globs `capabilities/**\/*` and loads json,
 * json5 and toml), every app permission file under `permissions/`, and every
 * Tauri config, whose `app.security.capabilities` may inline capabilities.
 * Files of any extension are listed, so {@link findNativeOnlyPermissionGrants}
 * can refuse every one that is not JSON.
 */
export function listTauriAclSources(root = TAURI_DESKTOP_ROOT) {
  const configs = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && TAURI_CONFIG_FILE.test(entry.name))
    .map((entry) => `${root}/${entry.name}`);
  return [
    ...walkFiles(`${root}/capabilities`),
    ...walkFiles(`${root}/permissions`),
    ...configs,
  ]
    .sort()
    .map((file) => [file, readFileSync(file, 'utf8')]);
}

function hasExactTauriCsp(csp) {
  if (!csp || typeof csp !== 'object' || Array.isArray(csp)) return false;
  const actualKeys = Object.keys(csp).sort();
  const expectedKeys = Object.keys(EXPECTED_TAURI_CSP).sort();
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every(
      (key, index) =>
        key === expectedKeys[index] && csp[key] === EXPECTED_TAURI_CSP[key],
    )
  );
}

export function findTauriCspViolations(content, windowsContent) {
  let config;
  try {
    config = JSON.parse(content);
  } catch {
    return ['Tauri config is not valid JSON'];
  }

  const security = config?.app?.security;
  if (!hasExactTauriCsp(security?.csp)) {
    return ['app.security.csp must be the exact Station desktop CSP'];
  }

  const violations = [];
  if (windowsContent !== undefined) {
    let windows;
    try {
      windows = JSON.parse(windowsContent);
    } catch {
      return ['Windows Tauri config is not valid JSON'];
    }
    const override = windows?.app?.security?.csp;
    const expected = {
      'script-src': "'self' 'wasm-unsafe-eval' http://station-plugin.localhost",
      'style-src': "'self' 'unsafe-inline' http://station-plugin.localhost",
    };
    if (
      !override ||
      Object.keys(override).length !== 2 ||
      Object.entries(expected).some(([key, value]) => override[key] !== value)
    ) {
      violations.push(
        'Windows CSP must admit only the exact installed-plugin protocol alias',
      );
    }
  }
  if (Object.hasOwn(security, 'devCsp')) {
    violations.push(
      'app.security.devCsp must be absent so development inherits csp',
    );
  }
  if (
    security.dangerousDisableAssetCspModification !== undefined &&
    security.dangerousDisableAssetCspModification !== false
  ) {
    violations.push(
      'app.security.dangerousDisableAssetCspModification must not disable Tauri CSP mutation',
    );
  }
  return violations;
}

export function findTauriNonceMarkerViolations(content) {
  return TAURI_NONCE_MARKER_PATTERN.test(content)
    ? []
    : [
        'src-ui/index.html must retain the exact Station Tauri script nonce marker',
      ];
}

export function findTauriResourceBoundaryViolations(
  baseContent,
  desktopContents,
  mobileContents,
  appImageContent,
) {
  const violations = [];
  const parse = (content, label) => {
    try {
      return JSON.parse(content);
    } catch {
      violations.push(`${label} is not valid JSON`);
      return {};
    }
  };
  const base = parse(baseContent, TAURI_BASE_CONFIG);
  if (base?.bundle?.resources !== undefined)
    violations.push('base config must not bundle desktop server resources');
  if (base?.build?.beforeBuildCommand !== 'npm run build:native-client')
    violations.push('base config must build only the native client');

  for (const [file, content] of desktopContents) {
    const config = parse(content, file);
    if (
      JSON.stringify(config?.bundle?.resources) !==
      JSON.stringify(EXPECTED_DESKTOP_RESOURCES)
    )
      violations.push(`${file} must bundle the exact desktop resources`);
    if (
      JSON.stringify(config?.bundle?.externalBin) !==
      JSON.stringify(['binaries/station-node'])
    )
      violations.push(
        `${file} must bundle the private Station Node executable`,
      );
    if (config?.build?.beforeBuildCommand !== 'npm run build:desktop:resources')
      violations.push(`${file} must build the embedded desktop runtime`);
  }
  for (const [file, content] of mobileContents) {
    const config = parse(content, file);
    if (config?.bundle?.resources !== undefined)
      violations.push(`${file} must not bundle desktop server resources`);
    if (config?.build?.beforeBuildCommand !== undefined)
      violations.push(`${file} must inherit the native-client build`);
  }
  if (!appImageContent) {
    violations.push(
      `${TAURI_APPIMAGE_CONFIG} must define the AppImage overlay`,
    );
    return violations;
  }
  const [appImageFile, appImageConfigContent] = appImageContent;
  const appImage = parse(appImageConfigContent, appImageFile);
  if (JSON.stringify(appImage?.build?.features) !== '["appimage-runtime"]')
    violations.push(`${appImageFile} must enable the AppImage runtime layout`);
  if (
    JSON.stringify(appImage?.bundle?.resources) !==
    JSON.stringify(EXPECTED_APPIMAGE_REMOVED_RESOURCES)
  ) {
    violations.push(
      `${appImageFile} must move the inherited server, node_modules, examples and schemas resources`,
    );
  }
  if (
    JSON.stringify(appImage?.bundle?.linux?.appimage?.files) !==
    JSON.stringify(EXPECTED_APPIMAGE_RUNTIME_FILES)
  ) {
    violations.push(
      `${appImageFile} must colocate the AppImage server and runtime tree outside usr/lib`,
    );
  }
  return violations;
}

const UI_SOURCE_ROOT = 'src-ui/src';
const UI_SOURCE_EXTENSIONS = ['.ts', '.tsx'];
const API_BASE_CONTEXT = 'src-ui/src/contexts/ApiBaseContext.tsx';
const CONNECTION_LIST =
  'packages/connect/src/react/connection-manager-modal/ConnectionListPanel.tsx';

function listTrackedUiSources() {
  const files = listTrackedFilesUnder(
    UI_SOURCE_ROOT,
    UI_SOURCE_EXTENSIONS,
  ).filter((file) => existsSync(file));
  assertScopeIsHonest({
    gate: 'native platform boundary',
    roots: [UI_SOURCE_ROOT],
    extensions: UI_SOURCE_EXTENSIONS,
    pinned: [`${UI_SOURCE_ROOT}/App.tsx`, API_BASE_CONTEXT],
    files,
  });
  return files.filter((file) => !file.includes('/__tests__/'));
}

export function findRendererCredentialBoundaryViolations(
  readText,
  uiSources = listTrackedUiSources(),
) {
  const violations = [];
  const forbidden =
    /credential_vault_(?:read|write)|createNativeCredentialVault|nativeCredentialStorage|platform\/native\/credentialVault/;
  for (const file of uiSources) {
    const content = readText(file);
    const match = forbidden.exec(content);
    if (match) {
      violations.push(
        `${file}:${lineNumberAt(content, match.index)} exposes native credential hydration or arbitrary keyring access`,
      );
    }
  }
  const apiBase = readText(API_BASE_CONTEXT);
  if (!apiBase.includes('new RejectingCredentialStorage()')) {
    violations.push(
      'src-ui/src/contexts/ApiBaseContext.tsx must install a rejecting desktop credential adapter',
    );
  }
  const connectionList = readText(CONNECTION_LIST);
  if (!connectionList.includes('allowManualCredentials &&')) {
    violations.push(
      'ConnectionListPanel must gate manual bearer controls outside native desktop',
    );
  }
  return violations;
}

function main() {
  const uiSources = listTrackedUiSources();
  const findings = findNativeBoundaryViolations(
    uiSources,
    // Without an encoding this yields a Buffer, and the first violation found
    // then died in lineNumberAt with "slice(...).split is not a function" —
    // so this gate could only ever report a clean run.
    (file) => readFileSync(file, 'utf8'),
  );
  const manifestFindings = findCapabilityManifestViolations(
    readFileSync(TAURI_CAPABILITY_MANIFEST, 'utf8'),
  );
  const desktopRootFlag = process.argv.indexOf('--desktop-root');
  const desktopRoot =
    desktopRootFlag === -1
      ? TAURI_DESKTOP_ROOT
      : (process.argv[desktopRootFlag + 1] ?? TAURI_DESKTOP_ROOT);
  const aclSources = listTauriAclSources(desktopRoot);
  const nativeOnlyGrantFindings = findNativeOnlyPermissionGrants(aclSources);
  const cspFindings = findTauriCspViolations(
    readFileSync(TAURI_BASE_CONFIG, 'utf8'),
    readFileSync(TAURI_WINDOWS_CONFIG, 'utf8'),
  );
  const resourceFindings = findTauriResourceBoundaryViolations(
    readFileSync(TAURI_BASE_CONFIG, 'utf8'),
    TAURI_DESKTOP_CONFIGS.map((file) => [file, readFileSync(file, 'utf8')]),
    TAURI_MOBILE_CONFIGS.map((file) => [file, readFileSync(file, 'utf8')]),
    [TAURI_APPIMAGE_CONFIG, readFileSync(TAURI_APPIMAGE_CONFIG, 'utf8')],
  );
  const nonceMarkerFindings = findTauriNonceMarkerViolations(
    readFileSync('src-ui/index.html', 'utf8'),
  );
  const credentialFindings = findRendererCredentialBoundaryViolations(
    (file) => readFileSync(file, 'utf8'),
    uiSources,
  );
  if (
    findings.length === 0 &&
    manifestFindings.length === 0 &&
    nativeOnlyGrantFindings.length === 0 &&
    cspFindings.length === 0 &&
    nonceMarkerFindings.length === 0 &&
    resourceFindings.length === 0 &&
    credentialFindings.length === 0
  ) {
    const rendererScope = describeScope({
      roots: [UI_SOURCE_ROOT],
      extensions: UI_SOURCE_EXTENSIONS,
      files: uiSources,
      extraFiles: [CONNECTION_LIST],
    });
    console.log(
      `OK: native adapter and credential checks passed for ${rendererScope} (tracked, excluding __tests__).`,
    );
    console.log(
      `OK: source grant checks passed for ${aclSources.length} file(s) in ${desktopRoot}/capabilities, ${desktopRoot}/permissions and ${desktopRoot}/tauri*.conf.json. Resolved Tauri ACL coverage is tracked in #3864.`,
    );
    console.log(
      `OK: checked ${TAURI_CAPABILITY_MANIFEST}, the CSP in ${TAURI_BASE_CONFIG} and ${TAURI_WINDOWS_CONFIG}, resource rules in ${TAURI_DESKTOP_CONFIGS.length + TAURI_MOBILE_CONFIGS.length + 2} named src-desktop configs, and nonce markers in src-ui/index.html.`,
    );
    return;
  }

  console.error('FAIL: native platform boundary violations:');
  for (const finding of findings) {
    console.error(
      `  ${finding.file}:${finding.line} ${finding.kind} (${finding.snippet})`,
    );
  }
  for (const finding of credentialFindings) console.error(`  ${finding}`);
  for (const finding of manifestFindings) {
    console.error(`  ${TAURI_CAPABILITY_MANIFEST}: ${finding}`);
  }
  for (const finding of nativeOnlyGrantFindings) console.error(`  ${finding}`);
  for (const finding of cspFindings) {
    console.error(`  src-desktop/tauri.conf.json: ${finding}`);
  }
  for (const finding of nonceMarkerFindings) {
    console.error(`  src-ui/index.html: ${finding}`);
  }
  for (const finding of resourceFindings) {
    console.error(`  ${finding}`);
  }
  process.exitCode = 1;
}

if (invokedDirectly(import.meta.url)) main();
