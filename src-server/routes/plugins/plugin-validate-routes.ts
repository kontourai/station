/**
 * `POST /api/plugins/validate` — an authoring check for a plugin that is not
 * installed (#2323 S1).
 *
 * An agent writing a plugin needs to know whether Station will accept it
 * before a person is asked to install it. This route runs a SUBSET of the
 * install preview's checks — manifest read and format dispatch, the
 * prompt-file safety scan, contribution conflicts, Workspace Pane catalog
 * conflicts — and reports them as diagnostics an author can act on. It does
 * NOT resolve dependencies (that reaches registry providers) and does not
 * derive the consent basis; a manifest that declares dependencies gets a
 * `dependencies-not-checked` warning rather than a silent pass.
 *
 * Four properties matter, and each is structural rather than a convention:
 *
 * 1. **Local folders only: no fetch or clone, and network filesystem paths
 *    are refused.** The source must be an absolute path to a folder on this
 *    host. A git or other URL, a UNC or device path, and a macOS automount
 *    path (`/net/…`, `/Network/…`) are refused by string checks before any
 *    filesystem call (`plugin-validate-source.ts`): the agent tool that calls
 *    this is auto-approved as read-only, and a clone or a stat of a network
 *    path would be egress (SSH keys, NTLM credentials) on an agent's say-so.
 *    A person checks a git source with the install preview.
 * 2. **It cannot become the first half of an install.** `POST /install`
 *    takes the operator's decision about specific bytes: a content digest, a
 *    grant revision, the permission set. This response carries no digest, no
 *    grant or registry revision, and no installation revision, so nothing it
 *    returns can be echoed into `/install` as a decision nobody made (the
 *    reason `install_plugin` refuses: `station-control-platform-tools.ts`).
 * 3. **It writes nothing.** The folder is read in place: no staging copy,
 *    nothing under `<home>/plugins`. `plugin.json` must be a regular file
 *    (not a symlink, FIFO or device) and is read with a byte cap, so the
 *    route can neither echo a file the manifest points at nor block on one.
 * 4. **It never builds.** A build runs `npm install` and writes `dist/`
 *    inside the tree it builds, which is a side effect on the author's own
 *    folder nobody asked for. The response says so (`bundle.checked: false`)
 *    instead of implying the bundle was proved. It does check that the
 *    declared entrypoint resolves (after symlinks) to a file inside the
 *    package, because the install build fails on a missing one.
 *
 * It is also deliberately stricter than `/preview` in one place: an Agent
 * Plugins manifest whose `io.kontourai.station` extension fails its schema
 * still loads (portable skills and MCP servers survive), but Station
 * contributes none of its panes. `/preview` reports that as `valid: true`.
 * For an author, a pane that silently never appears is the defect, so it is
 * an error here.
 */
import { existsSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type {
  ConflictInfo,
  PluginComponent,
  PluginManifest,
} from '@kontourai/station-contracts/plugin';
import {
  type AgentPluginManifestReport,
  parseAgentPluginManifest,
} from '@kontourai/station-shared/agent-plugin-manifest';
import type { Context, Hono } from 'hono';
import { mayRunCommandsOnHost } from '../../security/coding-authority.js';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
import { isContextSafetyError } from '../../services/orchestration/context-safety.js';
import { scanPluginPromptFileSafety } from '../../services/plugins/plugin-command-skill-source.js';
import {
  PLUGIN_MANIFEST_MAX_BYTES,
  readPluginManifestBytesBounded,
} from '../../services/plugins/plugin-manifest-bounded-read.js';
import {
  PluginManifestValidationError,
  parsePluginManifestDocumentWithFormat,
} from '../../services/plugins/plugin-manifest-loader.js';
import {
  getPermissionTier,
  requiredPermissionsForManifest,
} from '../../services/plugins/plugin-permissions.js';
import {
  detectPluginConflicts,
  detectWorkspacePaneCatalogConflicts,
} from '../../services/plugins/plugin-source.js';
import {
  type PluginValidateDiagnostic,
  type PluginValidateResult,
  pluginValidateResult,
  resolvePluginValidateSource,
} from '../../services/plugins/plugin-validate-source.js';
import type { Logger } from '../../utils/logger.js';
import {
  canonicalPath,
  isCanonicalPathStrictlyWithin,
} from '../../utils/path-containment.js';
import {
  errorMessage,
  getBody,
  pluginValidateSchema,
  validate,
} from '../schemas/schemas.js';

/** The shared manifest byte cap (#2342), under the name validate's tests import. */
export const PLUGIN_VALIDATE_MANIFEST_MAX_BYTES = PLUGIN_MANIFEST_MAX_BYTES;

interface PluginValidateRouteDeps {
  agentsDir: string;
  logger: Logger;
  pluginsDir: string;
  projectHomeDir: string;
  /**
   * Whether this caller may see every installed plugin, so conflicts with
   * installed contributors may be named. Absent or false: conflicts are not
   * checked, because their messages name installed plugins.
   */
  canSeeInstalledPlugins?: (c: Context) => boolean;
}

/** What `POST /validate` reads: a folder on this host, or uploaded text. */
export type PluginValidateInput = { source: string } | { manifest: string };

/** The refusal for a host folder read by a caller without the authority. */
const PLUGIN_VALIDATE_HOST_PATH_REFUSED = 'plugin-validate-host-path';

const UPLOADED_SOURCE = '<uploaded plugin.json>';

export function registerPluginValidateRoutes(
  app: Hono,
  deps: PluginValidateRouteDeps,
): void {
  app.post('/validate', validate(pluginValidateSchema), async (c) => {
    const body = getBody(c) as { source?: string; manifest?: string };
    // Reading a folder on this Station's computer needs the operator in
    // person or command authority (a device holding `coding:exec`), and
    // never an agent. Anyone else validates uploaded plugin.json text,
    // which reads nothing from the host.
    if (
      body.source !== undefined &&
      !mayRunCommandsOnHost(c.req.raw, grantedPairingScope(c))
    )
      return c.json(
        {
          success: false,
          code: PLUGIN_VALIDATE_HOST_PATH_REFUSED,
          error:
            "Reading a folder on this Station's computer needs its operator or a device allowed to run commands. Send the plugin.json content as `manifest` instead.",
        },
        403,
      );
    let includeConflicts = false;
    try {
      includeConflicts = deps.canSeeInstalledPlugins?.(c) === true;
    } catch {
      includeConflicts = false;
    }
    const result = await validatePluginSource(
      body.source !== undefined
        ? { source: body.source }
        : { manifest: body.manifest ?? '' },
      deps,
      { includeConflicts },
    );
    return c.json(result);
  });
}

/**
 * Reads `plugin.json` through the bounded reader `/preview` and `/install`
 * also use (#2342), and maps a refusal to a diagnostic.
 */
function readManifestBounded(
  dir: string,
):
  | { ok: true; raw: string }
  | { ok: false; diagnostic: PluginValidateDiagnostic } {
  const read = readPluginManifestBytesBounded(join(dir, 'plugin.json'));
  return read.ok
    ? read
    : {
        ok: false,
        diagnostic: {
          level: 'error',
          code: read.code,
          component: 'plugin.json',
          message: read.message,
        },
      };
}

async function validatePluginSource(
  input: PluginValidateInput,
  deps: PluginValidateRouteDeps,
  options: { includeConflicts: boolean } = { includeConflicts: true },
): Promise<PluginValidateResult> {
  const diagnostics: PluginValidateDiagnostic[] = [];
  const source = 'source' in input ? input.source : UPLOADED_SOURCE;
  const finish = (
    extra: Partial<Omit<PluginValidateResult, 'valid' | 'diagnostics'>> = {},
  ): PluginValidateResult => pluginValidateResult(source, diagnostics, extra);

  // Uploaded text: nothing below reads the host. Folder checks (prompt
  // files, entrypoint, bundle) need the folder and are reported as skipped.
  let pluginDir: string | undefined;
  let read: { ok: true; raw: string };
  if ('manifest' in input) {
    if (Buffer.byteLength(input.manifest, 'utf8') > PLUGIN_MANIFEST_MAX_BYTES) {
      diagnostics.push({
        level: 'error',
        code: 'manifest-too-large',
        component: 'plugin.json',
        message: `plugin.json is larger than ${PLUGIN_MANIFEST_MAX_BYTES} bytes.`,
      });
      return finish();
    }
    read = { ok: true, raw: input.manifest };
    diagnostics.push({
      level: 'warning',
      code: 'folder-not-checked',
      component: 'plugin.json',
      message:
        'Validated the uploaded plugin.json only. Prompt files, the entrypoint and the bundle are checked when the operator previews the plugin folder.',
    });
  } else {
    // String checks only, before any filesystem call: a stat of a UNC or
    // automount path is itself a network connection. Every filesystem call
    // below uses the NORMALIZED path the check approved, never the raw
    // string.
    const resolution = resolvePluginValidateSource(input.source);
    if (!resolution.ok) {
      diagnostics.push(resolution.diagnostic);
      return finish();
    }
    pluginDir = resolution.path;
    let isDirectory = false;
    try {
      isDirectory = statSync(pluginDir).isDirectory();
    } catch {}
    if (!isDirectory) {
      diagnostics.push({
        level: 'error',
        code: 'source-unavailable',
        message: `Source not found or not a folder: ${source}`,
      });
      return finish();
    }
    const bounded = readManifestBounded(pluginDir);
    if (!bounded.ok) {
      diagnostics.push(bounded.diagnostic);
      return finish();
    }
    read = bounded;
  }

  try {
    // Loader messages name the file they read; show the author a
    // package-relative path instead.
    const tidy = (message: string) =>
      pluginDir ? message.replaceAll(pluginDir, '<plugin root>') : message;

    let loaded: ReturnType<typeof parsePluginManifestDocumentWithFormat>;
    try {
      loaded = parsePluginManifestDocumentWithFormat(
        read.raw,
        pluginDir ? join(pluginDir, 'plugin.json') : 'plugin.json',
      );
    } catch (error) {
      // The loader throws only the first Agent Plugins report, and path
      // redaction can rewrite its text, so a text comparison cannot dedupe
      // it. When the parser's own reports carry an error, they are the same
      // failure with its location: use them instead of the thrown message.
      const reports = agentPluginReports(read.raw);
      diagnostics.push(
        ...(reports.some((report) => report.level === 'error')
          ? reports
          : [manifestErrorDiagnostic(error, tidy), ...reports]),
      );
      return finish();
    }
    const { manifest, format } = loaded;

    const reports =
      format === 'agent-plugin-1.0' ? agentPluginReports(read.raw) : [];
    if (loaded.stationExtension?.status === 'disabled') {
      // The loader's reason for a schema failure is generic; the parser's
      // report names the failing location. Fold both into one error.
      const schemaDetail = reports.find(
        (report) => report.code === 'station-extension-invalid',
      )?.message;
      diagnostics.push({
        level: 'error',
        code: 'station-extension-disabled',
        component: 'plugin.json#extensions.io.kontourai.station',
        message: `Station would disable this plugin's io.kontourai.station extension, so none of its panes, capabilities or permissions would take effect: ${tidy(loaded.stationExtension.reason ?? 'unknown reason')}${schemaDetail ? ` (${schemaDetail})` : ''}`,
      });
    }
    diagnostics.push(
      ...reports.filter(
        (report) => report.code !== 'station-extension-invalid',
      ),
    );

    // The scan reads `prompts` from the RAW document root, as `/preview` and
    // install do; handing it the normalized manifest would scan a different
    // field (the extension's) and disagree with the installer. It gets the
    // raw document parsed from the bounded read, so it never re-opens
    // plugin.json either.
    const blocked = pluginDir
      ? scanPluginPromptFileSafety(
          pluginDir,
          manifest.name,
          JSON.parse(read.raw) as Pick<PluginManifest, 'prompts'>,
        )
      : [];
    for (const file of blocked) {
      diagnostics.push({
        level: 'error',
        code: 'unsafe-prompt-file',
        component: tidy(file.file),
        message: `Prompt file '${tidy(file.file)}' contains content Station blocks from agent context; install would refuse this plugin.`,
        findings: file.findings,
      });
    }

    // Conflict messages name installed contributors, so only a caller who
    // may see every installed plugin gets them.
    const conflicts = options.includeConflicts
      ? [
          ...detectPluginConflicts(
            manifest,
            deps.agentsDir,
            deps.pluginsDir,
            deps.logger,
          ),
          ...detectWorkspacePaneCatalogConflicts(manifest, deps.projectHomeDir),
        ]
      : [];
    if (!options.includeConflicts)
      diagnostics.push({
        level: 'warning',
        code: 'conflicts-not-checked',
        component: 'plugin.json',
        message:
          "Conflicts with installed apps are checked when this Station's operator previews the install.",
      });
    for (const conflict of conflicts) {
      diagnostics.push(
        conflict.type === 'pane'
          ? {
              level: 'error',
              code: 'pane-conflict',
              component: conflict.id,
              message: `Workspace Pane '${conflict.id}' is already declared by '${conflict.existingSource ?? 'another contributor'}'; install would refuse it. Choose a different pane id.`,
            }
          : {
              level: 'warning',
              code: `${conflict.type}-conflict`,
              component: conflict.id,
              message: `${conflict.type} '${conflict.id}' already exists (${conflict.existingSource ?? 'installed'}); the person installing will have to skip or replace it.`,
            },
      );
    }
    diagnostics.push(...paneAuthoringWarnings(manifest));
    if (manifest.dependencies?.length) {
      diagnostics.push({
        level: 'warning',
        code: 'dependencies-not-checked',
        component: 'plugin.json#dependencies',
        message: `This plugin declares dependencies (${manifest.dependencies.map((dependency) => dependency.id).join(', ')}). Validation does not resolve them; the install preview does, and refuses one it cannot find.`,
      });
    }

    const entrypoint =
      manifest.entrypoint && pluginDir
        ? checkEntrypoint(pluginDir, manifest.entrypoint)
        : undefined;
    if (entrypoint && !entrypoint.present) {
      diagnostics.push({
        level: 'error',
        code: 'entrypoint-missing',
        component: 'plugin.json#entrypoint',
        message: `Entrypoint '${entrypoint.path}' is not a file inside the plugin; the install build would fail.`,
      });
    }
    // Without an entrypoint the install builds nothing and serves whatever
    // `dist/bundle.js` the package already carries; with neither, a
    // plugin-component pane has no component to render.
    if (
      pluginDir &&
      !manifest.entrypoint &&
      manifest.workspacePanes?.length &&
      !existsSync(join(pluginDir, 'dist', 'bundle.js'))
    ) {
      const componentPanes = manifest.workspacePanes.filter(
        (pane) => pane.renderer.kind === 'plugin-component',
      );
      if (componentPanes.length > 0) {
        diagnostics.push({
          level: 'error',
          code: 'entrypoint-required',
          component: 'plugin.json#entrypoint',
          message:
            'A plugin-component pane renders a component from the plugin bundle, so the manifest needs an entrypoint (for example "./src/index.tsx") that exports `components`.',
        });
      }
    }

    const required = [...requiredPermissionsForManifest(manifest)].sort();
    return finish({
      format,
      plugin: {
        name: manifest.name,
        version: manifest.version,
        ...(manifest.displayName ? { displayName: manifest.displayName } : {}),
        ...(manifest.description ? { description: manifest.description } : {}),
      },
      components: summarizeContributions(
        manifest,
        conflicts,
        deps.projectHomeDir,
      ),
      conflicts,
      permissions: {
        required,
        tiers: required.map((permission) => ({
          permission,
          tier: getPermissionTier(permission),
        })),
      },
      ...(entrypoint ? { entrypoint } : {}),
    });
  } catch (error) {
    diagnostics.push(
      isContextSafetyError(error)
        ? {
            level: 'error',
            code: 'unsafe-context',
            message: error.message,
            findings: error.findings,
          }
        : {
            level: 'error',
            code: 'validation-failed',
            message: `Station could not finish validating this plugin: ${errorMessage(error)}`,
          },
    );
    return finish();
  }
}

function manifestErrorDiagnostic(
  error: unknown,
  tidy: (message: string) => string,
): PluginValidateDiagnostic {
  if (isContextSafetyError(error)) {
    return {
      level: 'error',
      code: 'unsafe-manifest',
      component: 'plugin.json',
      message: tidy(error.message),
      findings: error.findings,
    };
  }
  if (error instanceof PluginManifestValidationError) {
    return {
      level: 'error',
      code: error.code,
      component: 'plugin.json',
      message: tidy(error.message),
    };
  }
  if (error instanceof SyntaxError) {
    return {
      level: 'error',
      code: 'manifest-not-json',
      component: 'plugin.json',
      message: `plugin.json is not valid JSON: ${error.message}`,
    };
  }
  return {
    level: 'error',
    code: 'invalid-manifest',
    component: 'plugin.json',
    message: tidy(errorMessage(error)),
  };
}

/**
 * The Agent Plugins parser's own reports. The loader keeps only the first
 * failure and turns a Station-extension schema failure into a generic
 * "disabled" reason; the reports carry the location, and warnings (unknown
 * root fields) the loader never surfaces at all.
 */
function agentPluginReports(raw: string): PluginValidateDiagnostic[] {
  let candidate: unknown;
  try {
    candidate = JSON.parse(raw);
  } catch {
    return [];
  }
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    typeof (candidate as { $schema?: unknown }).$schema !== 'string' ||
    !(candidate as { $schema: string }).$schema.startsWith(
      'https://agent-plugins.org/schemas/',
    )
  ) {
    return [];
  }
  const reports: AgentPluginManifestReport[] = [];
  parseAgentPluginManifest(candidate, (report) => reports.push(report));
  return reports.map((report) => ({
    level: report.level,
    code: report.code,
    message: report.message,
    ...(report.component ? { component: report.component } : {}),
  }));
}

function checkEntrypoint(
  pluginDir: string,
  entrypoint: string,
): { path: string; present: boolean } {
  // Match the install build's physical containment check.
  const root = canonicalPath(pluginDir);
  const lexical = join(root, entrypoint);
  const lexicalInside = isCanonicalPathStrictlyWithin(root, lexical);
  const shown = lexicalInside
    ? relative(root, lexical).split(sep).join('/')
    : entrypoint;
  let target: string;
  try {
    target = canonicalPath(lexical);
  } catch {
    return { path: shown, present: false };
  }
  const inside = isCanonicalPathStrictlyWithin(root, target);
  let present = false;
  try {
    present = inside && statSync(target).isFile();
  } catch {}
  return { path: shown, present };
}

/**
 * Checks the install path does not make, for mistakes that surface only
 * when a person tries to place the pane.
 */
function paneAuthoringWarnings(
  manifest: PluginManifest,
): PluginValidateDiagnostic[] {
  const warnings: PluginValidateDiagnostic[] = [];
  const seen = new Map<string, string>();
  for (const pane of manifest.workspacePanes ?? []) {
    const previous = seen.get(pane.rendererId);
    if (previous !== undefined) {
      warnings.push({
        level: 'warning',
        code: 'duplicate-renderer-id',
        component: pane.id,
        message: `Workspace Pane '${pane.id}' reuses rendererId '${pane.rendererId}' from pane '${previous}'. Give each pane its own rendererId.`,
      });
    } else {
      seen.set(pane.rendererId, pane.id);
    }
  }
  return warnings;
}

/** The same contribution summary `/preview` shows, without its consent fields. */
function summarizeContributions(
  manifest: PluginManifest,
  conflicts: readonly ConflictInfo[],
  projectHomeDir: string,
): PluginComponent[] {
  const components: PluginComponent[] = [];
  const conflictFor = (type: ConflictInfo['type'], id: string) =>
    conflicts.find((entry) => entry.type === type && entry.id === id);
  for (const agent of manifest.agents ?? []) {
    components.push({
      type: 'agent',
      id: agent.slug,
      detail: agent.source,
      conflict: conflictFor('agent', agent.slug),
    });
  }
  if (manifest.layout) {
    components.push({
      type: 'layout',
      id: manifest.layout.slug,
      detail: manifest.layout.source,
      conflict: conflictFor('layout', manifest.layout.slug),
    });
  }
  for (const pane of manifest.workspacePanes ?? []) {
    components.push({
      type: 'pane',
      id: pane.id,
      detail: `${pane.renderer.kind}:${pane.rendererId}`,
      conflict: conflictFor('pane', pane.id),
      skippable: false,
    });
  }
  for (const provider of manifest.providers ?? []) {
    components.push({
      type: 'provider',
      id: provider.type,
      detail: provider.module,
    });
  }
  for (const toolId of manifest.integrations?.required ?? []) {
    const installed = existsSync(
      join(projectHomeDir, 'integrations', toolId, 'integration.json'),
    );
    components.push({
      type: 'tool',
      id: toolId,
      detail: installed ? 'already installed' : 'will install',
    });
  }
  return components;
}
