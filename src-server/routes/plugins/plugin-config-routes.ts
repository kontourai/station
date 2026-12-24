import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  PluginManifest,
  PluginSettingField,
} from '@kontourai/station-contracts/plugin';
import {
  assertRequiredSlotDefaultMutable,
  parseRequiredSlotAssignments,
} from '@kontourai/station-contracts/required-slots';
import type { ServerEventName } from '@kontourai/station-contracts/runtime-events';
import {
  containsKnownCredential,
  isSecretField,
} from '@kontourai/station-shared/redaction';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { isContextSafetyError } from '../../services/orchestration/context-safety.js';
import type { PackageMcpAdmissionJournal } from '../../services/plugins/package-mcp-admission.js';
import { withPluginContentLock } from '../../services/plugins/plugin-content-integrity.js';
import { assertPluginNameSegment } from '../../services/plugins/plugin-install-transaction.js';
import {
  capturePluginRuntimeArtifact,
  type PluginRuntimeArtifact,
} from '../../services/plugins/plugin-runtime-artifact.js';
import { pluginSettingsUpdates } from '../../telemetry/metrics.js';
import { execGit } from '../../utils/git-exec.js';
import type { Logger } from '../../utils/logger.js';
import { ownGitRepositoryArgs } from '../../utils/own-git-repository.js';
import { nullPrototypeCopy } from '../../utils/reserved-object-keys.js';
import {
  errorMessage,
  getBody,
  param,
  pluginOverridesSchema,
  pluginSettingsSchema,
  validate,
} from '../schemas/schemas.js';
import { stationPluginOperatorOnly } from './plugin-operator-authority.js';

interface PluginConfigRouteDeps {
  packageMcpJournal?: PackageMcpAdmissionJournal;
  pluginsDir: string;
  projectHomeDir: string;
  logger: Logger;
  eventBus?: {
    emit: (event: ServerEventName, data?: Record<string, unknown>) => void;
  };
  /**
   * Whether this request's principal may see the named plugin, the
   * projection `GET /api/plugins` applies (#2067). A plugin outside it
   * answers every route here exactly as an absent one, before anything is
   * read. `undefined` is a composition with no visibility: it answers none.
   */
  canSeePlugin: ((c: Context, name: string) => boolean) | undefined;
}

/**
 * archive#3576: `field.secret` is manifest-author-controlled, so a plugin
 * author who declares a genuinely sensitive setting and forgets
 * `"secret": true` would otherwise have its value sent to every client that
 * receives `PLUGINS_SETTINGS_CHANGED`. That channel was `broadcast` — every
 * connected client, unconditionally — and is `scoped` since #2067, reaching
 * only subscribers whose plugin projection includes the named plugin. This
 * defense is unchanged and still load-bearing: the projection decides WHO
 * may hear about a plugin, never which of its fields are safe to send. It
 * is a
 * second, independent line of defense on top of the manifest declaration,
 * on two axes reused from `@kontourai/station-shared/redaction` rather than
 * minting a new pattern set:
 *
 * 1. Key-name axis (`isSecretField`, the same classifier `redactDeep` walks
 *    an object with) — the issue's actual scenario is a field NAMED
 *    `apiKey`/`apiToken`/`clientSecret`/etc. This axis is type-agnostic
 *    (matches regardless of the stored value's shape or type). It is NOT
 *    false-positive-free: `isSecretField` is tuned for log redaction, where
 *    over-redacting is free, not for a withholding gate, where it isn't.
 *    A standard OAuth-shaped manifest (`authorizationUrl`, `tokenEndpoint`,
 *    `tokenUrl`) is entirely non-secret and entirely withheld by this axis,
 *    along with `apiKeyHeaderName`/`apiKeyEnvVar` (the NAME of a header/env
 *    var, not a credential), `cookieName`/`cookieDomain`, and
 *    `passwordMinLength`/`passwordPolicyUrl`/`credentialProvider` (a number
 *    and two descriptive strings, none of them a secret). There is no
 *    remedy for a plugin author who hits this today — the manifest has no
 *    `broadcast: true`/allow-list opt-in — so an affected field is simply
 *    unavailable to every client of this event, permanently, with only the
 *    logged warning as a signal. Kept as WITHHOLD anyway (same disposition
 *    as a declared `field.secret`): a missing `authorizationUrl` on a
 *    channel nothing in this repo currently consumes is a strictly better
 *    failure than broadcasting a live `apiKey` to every connected client.
 * 2. Value-shape axis (`containsKnownCredential`, which is a key-name-in-text scan
 *    over the value's own contents — `redactContextualFields` — followed by
 *    `SECRET_PATTERNS`) — a lower-confidence second net for a value that
 *    looks credential-shaped under a name that doesn't. Measured on its
 *    own, it caught only 2/14 real credential shapes, and it produces real
 *    false positives on ordinary strings ("Basic plan", "Bearer token",
 *    prose containing the word "password"). A match here is WARNED but
 *    still EMITTED — withholding a value on a match this unreliable buys no
 *    real confidentiality (an attacker-relevant secret named plainly enough
 *    to slip past axis 1 rarely also collides with `SECRET_PATTERNS`) and
 *    would otherwise silently drop a legitimate setting from every
 *    subsequent broadcast with nothing signalling it to the client.
 *
 * Both axes reach inside an object- or array-typed value (#391): the
 * settings body is not validated against `field.type`, so a field can hold
 * `{"token":"…"}`. A nested key the key axis matches withholds the whole
 * field, and a nested string the value axis matches warns, exactly as they
 * would at the top level.
 *
 * `field.secret` remains the primary, author-declared signal; these two
 * axes only catch what that declaration missed.
 *
 * `changedKeys`, when given, limits the warnings to the fields this request
 * changed (#391): a stored value that trips an axis is still withheld from
 * every later event, but it is not re-logged on every unrelated PUT, even
 * when the client resends it unchanged.
 */
export function emittedPluginSettings(
  pluginName: string,
  manifestSettings: PluginSettingField[],
  nextSettings: Record<string, unknown>,
  logger: Logger,
  changedKeys?: ReadonlySet<string>,
): Record<string, unknown> {
  const emitted: Record<string, unknown> = Object.create(null);
  for (const field of manifestSettings) {
    if (field.secret || !Object.hasOwn(nextSettings, field.key)) continue;
    const value = nextSettings[field.key];
    const warn = (message: string) => {
      if (!changedKeys || changedKeys.has(field.key)) logger.warn(message);
    };
    const scan = scanSettingValue(value);

    if (isSecretField(field.key) || scan.secretKey !== undefined) {
      warn(
        scan.secretKey === undefined || isSecretField(field.key)
          ? `Plugin '${pluginName}' setting '${field.key}' is not declared secret but its key name matches a known secret-field name; withholding it from the plugins:settings-changed event.`
          : `Plugin '${pluginName}' setting '${field.key}' is not declared secret but it holds a nested key ('${scan.secretKey}') that matches a known secret-field name; withholding it from the plugins:settings-changed event.`,
      );
      continue;
    }

    if (scan.credentialShaped) {
      warn(
        `Plugin '${pluginName}' setting '${field.key}' is not declared secret but its value matched a secret-shaped pattern during redaction; emitting it as-is on the plugins:settings-changed event because a value-only match is not reliable enough to withhold (this may be a false positive, e.g. a "Basic"/"Bearer"-prefixed non-credential string).`,
      );
    }

    emitted[field.key] = value;
  }
  return emitted;
}

/**
 * Walks a setting value for both axes: the first nested key `isSecretField`
 * matches, and whether any string in it is credential-shaped. Depth is
 * already bounded by `pluginSettingsSchema` and size by the route's body
 * cap.
 */
function scanSettingValue(value: unknown): {
  secretKey?: string;
  credentialShaped: boolean;
} {
  let credentialShaped = false;
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current === 'string') {
      if (!credentialShaped && current && containsKnownCredential(current))
        credentialShaped = true;
      continue;
    }
    if (typeof current !== 'object' || current === null) continue;
    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
      continue;
    }
    for (const [key, nested] of Object.entries(current)) {
      if (isSecretField(key)) return { secretKey: key, credentialShaped };
      pending.push(nested);
    }
  }
  return { credentialShaped };
}

/**
 * The keys a settings PUT actually changed (#391): new, or holding a value
 * that differs from the stored one. The settings UI sends every stored value
 * with each edit, so the keys of the body alone would re-warn on every save.
 */
function changedSettingKeys(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Set<string> {
  const changed = new Set<string>();
  for (const [key, value] of Object.entries(incoming)) {
    if (
      !Object.hasOwn(existing, key) ||
      !isDeepStrictEqual(existing[key], value)
    )
      changed.add(key);
  }
  return changed;
}

/**
 * The most a settings PUT body may carry (#391). Every string in it is run
 * through the credential patterns before the change event is emitted, so the
 * body is bounded before it is parsed.
 */
export const PLUGIN_SETTINGS_MAX_BODY_BYTES = 256 * 1024;

function callerMaySeePlugin(
  deps: Pick<PluginConfigRouteDeps, 'canSeePlugin'>,
  c: Context,
  name: string,
): boolean {
  try {
    return deps.canSeePlugin?.(c, name) === true;
  } catch {
    // An unresolved principal sees no plugin, as in the plugin list.
    return false;
  }
}

export function registerPluginConfigRoutes(
  app: Hono,
  deps: PluginConfigRouteDeps,
): void {
  const { eventBus, logger, pluginsDir, projectHomeDir } = deps;
  const captures = new WeakMap<object, PluginRuntimeArtifact>();
  const capture: MiddlewareHandler = async (c, next) => {
    let name: string;
    try {
      name = decodeURIComponent(param(c, 'name'));
      if (c.req.method === 'PUT')
        assertRequiredSlotDefaultMutable(name, 'disable');
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
    // Hidden equals absent: the same 404 the capture below gives a plugin
    // nobody installed, before the installation is read.
    if (!callerMaySeePlugin(deps, c, name))
      return c.json({ error: 'Plugin is absent or not ready' }, 404);
    const run = async () => {
      try {
        const artifact = capturePluginRuntimeArtifact(
          pluginsDir,
          name,
          deps.packageMcpJournal,
        );
        if (!artifact)
          return c.json({ error: 'Plugin is absent or not ready' }, 404);
        captures.set(c, artifact);
        await next();
        if (!artifact.isCurrent())
          return c.json(
            {
              error:
                'Plugin changed during configuration access; changes may have been saved. Reload and inspect before retrying',
            },
            409,
          );
      } catch (error) {
        return c.json(
          { error: errorMessage(error) },
          isContextSafetyError(error) ? 400 : 500,
        );
      } finally {
        captures.delete(c);
      }
    };
    if (c.req.method === 'PUT')
      return withPluginContentLock(pluginsDir, name, run);
    return run();
  };

  app.get('/:name/settings', capture, async (c) => {
    const name = decodeURIComponent(param(c, 'name'));
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
    try {
      const manifest = captures.get(c)!.manifest;
      const schema = manifest.settings || [];

      const { ConfigLoader } = await import('../../domain/config-loader.js');
      const configLoader = new ConfigLoader({ projectHomeDir });
      const overrides = await configLoader.loadPluginOverrides();
      const values = overrides[manifest.name || name]?.settings || {};

      // Null-prototype: `field.key` is manifest-author-controlled, so a
      // declared field keyed `constructor` would otherwise read
      // `Object.prototype.constructor` out of `values` and serialize the
      // `Object` function into the response (archive#4307).
      const merged: Record<string, unknown> = Object.create(null);
      for (const field of schema) {
        if (field.secret) {
          merged[field.key] = null;
          continue;
        }
        merged[field.key] = values[field.key] ?? field.default ?? null;
      }

      return c.json({ schema, values: merged });
    } catch (error: unknown) {
      if (isContextSafetyError(error)) {
        return c.json({ error: error.message }, 400);
      }
      return c.json({ error: errorMessage(error) }, 500);
    }
  });

  app.put(
    '/:name/settings',
    stationPluginOperatorOnly('change plugin settings'),
    validate(pluginSettingsSchema, {
      maxBodyBytes: PLUGIN_SETTINGS_MAX_BODY_BYTES,
    }),
    capture,
    async (c) => {
      const name = decodeURIComponent(param(c, 'name'));
      try {
        assertPluginNameSegment(name);
      } catch (error) {
        return c.json({ error: errorMessage(error) }, 400);
      }
      const body = getBody(c);
      const { ConfigLoader } = await import('../../domain/config-loader.js');
      const configLoader = new ConfigLoader({ projectHomeDir });
      const overrides = await configLoader.loadPluginOverrides();
      // The read is guarded here, as it is on GET and on the changelog route
      // (archive#4307 review): a REFUSED manifest — a name that is not a
      // canonical plugin id, a reserved settings key, a hidden-unicode channel —
      // throws, and unguarded that surfaced as Hono's bodiless 500 with no
      // mention of what was wrong. Same disposition as GET: a context-safety
      // refusal is the caller's 400, anything else is a 500 that at least names
      // the reason.
      let manifest: PluginManifest;
      try {
        manifest = captures.get(c)!.manifest;
      } catch (error: unknown) {
        // `errorMessage` on both branches, not the raw `.message` the GET path
        // carries as a reviewed egress exception: it is the same text through
        // the common sanitizing boundary, so this adds no new outward-error
        // surface to review.
        if (isContextSafetyError(error)) {
          return c.json({ error: errorMessage(error) }, 400);
        }
        return c.json({ error: errorMessage(error) }, 500);
      }
      const pluginName = manifest.name || name;
      const existingSettings = overrides[pluginName]?.settings || {};
      // Null-prototype (archive#4307). Both loops below write keys that are not
      // ours: `field.key` comes from the manifest and the second loop copies
      // EVERY undeclared key from the request body verbatim, so a body of
      // `{"settings":{"__proto__":{…}}}` would otherwise hit the prototype
      // setter — the value would not persist (it is not an own property, so
      // `JSON.stringify` drops it) while the route answered success. The
      // reserved-key/null-prototype policy is the grants store's
      // (`services/plugins/grants-file-store.ts` decision 5, shared via
      // `utils/reserved-object-keys.ts`).
      const nextSettings: Record<string, unknown> =
        nullPrototypeCopy(existingSettings);
      const incomingSettings = body.settings || {};

      for (const field of manifest.settings || []) {
        if (!Object.hasOwn(incomingSettings, field.key)) continue;
        const value = incomingSettings[field.key];
        if (field.secret && (value === null || value === undefined)) {
          continue;
        }
        nextSettings[field.key] = value;
      }
      for (const [key, value] of Object.entries(incomingSettings)) {
        if ((manifest.settings || []).some((field) => field.key === key)) {
          continue;
        }
        nextSettings[key] = value;
      }

      if (!overrides[pluginName]) {
        overrides[pluginName] = Object.create(null);
      }
      overrides[pluginName].settings = nextSettings as Record<
        string,
        string | number | boolean
      >;
      if (!captures.get(c)!.isCurrent())
        return c.json({ error: 'Plugin changed; reload before retrying' }, 409);
      await configLoader.savePluginOverrides(overrides);
      pluginSettingsUpdates.add(1, { plugin: pluginName });
      eventBus?.emit('plugins:settings-changed', {
        name: pluginName,
        settings: emittedPluginSettings(
          pluginName,
          manifest.settings || [],
          nextSettings,
          logger,
          changedSettingKeys(existingSettings, incomingSettings),
        ),
      });

      return c.json({ success: true });
    },
  );

  app.get('/:name/changelog', capture, async (c) => {
    const name = decodeURIComponent(param(c, 'name'));
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
    const pluginDir = captures.get(c)!.packageRoot;

    // Only the plugin's own repository: never one enclosing `pluginDir`.
    const own = ownGitRepositoryArgs(pluginDir);
    if (!own) {
      return c.json({ entries: [], source: 'local' });
    }

    try {
      const { stdout } = await execGit(
        [
          ...own,
          'log',
          '--oneline',
          '--no-decorate',
          '-20',
          '--format=%H|%h|%s|%an|%aI',
        ],
        { cwd: pluginDir, encoding: 'utf-8' },
      );

      const entries = stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [hash, short, subject, author, date] = line.split('|');
          return { hash, short, subject, author, date };
        });

      const changelogPath = join(pluginDir, 'CHANGELOG.md');
      const changelog = existsSync(changelogPath)
        ? await readFile(changelogPath, 'utf-8')
        : null;

      return c.json({ entries, source: 'git', changelog });
    } catch (error: unknown) {
      return c.json({ entries: [], source: 'git', error: errorMessage(error) });
    }
  });

  app.get('/:name/providers', capture, async (c) => {
    const name = decodeURIComponent(param(c, 'name'));
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
    try {
      const manifest = captures.get(c)!.manifest;
      const { ConfigLoader } = await import('../../domain/config-loader.js');
      const configLoader = new ConfigLoader({ projectHomeDir });
      const overrides = await configLoader.loadPluginOverrides();
      const disabled = overrides[manifest.name || name]?.disabled ?? [];

      const providers = (manifest.providers || []).map((provider) => ({
        type: provider.type,
        module: provider.module,
        layout: provider.layout ?? null,
        enabled: !disabled.includes(provider.type),
      }));

      return c.json({ providers });
    } catch (error: unknown) {
      if (isContextSafetyError(error)) {
        return c.json({ error: error.message }, 400);
      }
      return c.json({ error: errorMessage(error) }, 500);
    }
  });

  app.get('/:name/overrides', capture, async (c) => {
    const name = decodeURIComponent(param(c, 'name'));
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
    const { ConfigLoader } = await import('../../domain/config-loader.js');
    const configLoader = new ConfigLoader({ projectHomeDir });
    const overrides = await configLoader.loadPluginOverrides();
    const override = overrides[name] ?? {};
    return c.json({ disabled: override.disabled ?? [] });
  });

  app.put(
    '/:name/overrides',
    stationPluginOperatorOnly('change plugin contribution overrides'),
    validate(pluginOverridesSchema),
    capture,
    async (c) => {
      const name = decodeURIComponent(param(c, 'name'));
      try {
        assertPluginNameSegment(name);
      } catch (error) {
        return c.json({ error: errorMessage(error) }, 400);
      }
      const body = getBody(c);
      if (Object.hasOwn(body, 'requiredSlots')) {
        try {
          parseRequiredSlotAssignments(body.requiredSlots);
        } catch (error) {
          return c.json({ error: errorMessage(error) }, 400);
        }
        return c.json(
          {
            error: 'Slot overrides require approval through Home settings',
          },
          400,
        );
      }
      const { ConfigLoader } = await import('../../domain/config-loader.js');
      const configLoader = new ConfigLoader({ projectHomeDir });
      const overrides = await configLoader.loadPluginOverrides();
      // Null-prototype, matching the settings route's initializer above: a plain
      // object literal here would put a plain-prototype value back into the
      // null-prototype map on the very next save, defeating the invariant
      // `loadPluginOverrides` documents (archive#4307 review).
      overrides[name] = Object.assign(Object.create(null), overrides[name], {
        disabled: body.disabled || [],
      });
      if (!captures.get(c)!.isCurrent())
        return c.json({ error: 'Plugin changed; reload before retrying' }, 409);
      await configLoader.savePluginOverrides(overrides);
      return c.json({ success: true });
    },
  );
}
