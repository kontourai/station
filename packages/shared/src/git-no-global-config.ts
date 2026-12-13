/**
 * The environment that makes a git step read no user configuration, and the
 * helpers that keep that environment the only one a child sees.
 *
 * `GIT_CONFIG_GLOBAL` set to the empty string is "no global config file", and
 * `GIT_CONFIG_NOSYSTEM=1` drops the system file. It is the empty string and
 * not the null device because Git for Windows cannot open the null device as
 * a config file (`fatal: unable to access '\\.\nul'`, #5721), and not a file
 * Station owns because a file is an input something running as Station's own
 * account could change. Nothing is read, so nothing can be planted.
 *
 * Needs a Git that knows `GIT_CONFIG_GLOBAL` (2.32 or newer, as the null
 * device did); qualified on Git for Windows 2.53.
 */
export const NO_GLOBAL_GIT_CONFIG_ENV = {
  GIT_CONFIG_GLOBAL: '',
  GIT_CONFIG_NOSYSTEM: '1',
} as const;

/**
 * An environment name as the operating system compares it. Windows folds
 * case (`git_config_global` IS `GIT_CONFIG_GLOBAL` to the child), and Node's
 * snapshots of `process.env` keep whichever spelling the parent used, so a
 * scrub or an override that compares names exactly leaves the other spelling
 * behind. Everywhere else names are exact.
 */
export function foldEnvName(
  name: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32' ? name.toUpperCase() : name;
}

/**
 * `env` with one spelling of each name. An environment that spells a name more
 * than once (`Git_X` and `GIT_X` on Windows) is ambiguous: a child resolves it
 * its own way and `readEnv` could answer another. Here the LAST spelling in the
 * object's own order wins and the earlier ones are dropped; a last value of
 * `undefined` removes the name. Names are exact off Windows, so nothing changes
 * there.
 */
function normalizeEnv(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  const spelled = new Map<string, string>();
  for (const [key, value] of Object.entries(env)) {
    const folded = foldEnvName(key, platform);
    const earlier = spelled.get(folded);
    if (earlier !== undefined) {
      delete out[earlier];
      spelled.delete(folded);
    }
    if (value === undefined) continue;
    out[key] = value;
    spelled.set(folded, key);
  }
  return out;
}

/**
 * A copy of `base` without any spelling of the listed `names`, and without
 * any name a `patterns` entry matches. Patterns are written for the
 * upper-case spelling (`/^GIT_CONFIG_KEY_\d+$/`) and tested against the
 * folded name. `base` is normalized first (see {@link normalizeEnv}).
 */
export function omitEnv(
  base: NodeJS.ProcessEnv,
  names: readonly string[],
  patterns: readonly RegExp[] = [],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const dropped = new Set(names.map((name) => foldEnvName(name, platform)));
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(normalizeEnv(base, platform))) {
    const folded = foldEnvName(key, platform);
    if (dropped.has(folded) || patterns.some((p) => p.test(folded))) continue;
    env[key] = value;
  }
  return env;
}

/**
 * `base` with `overrides` on top. Every layer is normalized first (see
 * {@link normalizeEnv}): a layer that spells one name twice keeps its LAST
 * spelling, in the layer's own order. Every spelling of an overridden name in
 * `base` is then dropped, so the child sees exactly one spelling of every
 * name, and for an overridden name it is the explicit one. An override whose
 * value is `undefined` removes the name.
 *
 * {@link readEnv} agrees with a child for the NORMALIZED result this returns.
 * An object that was never normalized may spell a name twice, and a child
 * resolves that its own way; do not read such an object and expect the
 * child's answer.
 */
export function overlayEnv(
  base: NodeJS.ProcessEnv,
  overrides: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env = omitEnv(base, Object.keys(overrides), [], platform);
  return Object.assign(env, normalizeEnv(overrides, platform));
}

/**
 * The value `env` holds for `name`, under the platform's name comparison. When
 * an environment spells the name more than once the last spelling wins, the
 * rule {@link normalizeEnv} applies. That is a child's answer only for an
 * environment {@link overlayEnv} or {@link omitEnv} produced.
 */
export function readEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const folded = foldEnvName(name, platform);
  let found: string | undefined;
  for (const [key, value] of Object.entries(env)) {
    if (foldEnvName(key, platform) === folded) found = value;
  }
  return found;
}
