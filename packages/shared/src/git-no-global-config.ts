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
 * A copy of `base` without any spelling of the listed `names`, and without
 * any name a `patterns` entry matches. Patterns are written for the
 * upper-case spelling (`/^GIT_CONFIG_KEY_\d+$/`) and tested against the
 * folded name.
 */
export function omitEnv(
  base: NodeJS.ProcessEnv,
  names: readonly string[],
  patterns: readonly RegExp[] = [],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const dropped = new Set(names.map((name) => foldEnvName(name, platform)));
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    const folded = foldEnvName(key, platform);
    if (dropped.has(folded) || patterns.some((p) => p.test(folded))) continue;
    env[key] = value;
  }
  return env;
}

/**
 * `base` with `overrides` on top. Every spelling of an overridden name in
 * `base` is dropped first, so the child sees exactly one spelling and it is
 * the explicit one. An override whose value is `undefined` removes the name.
 * A layer that spells one name twice (`Git_X` and `GIT_X` on Windows) is
 * resolved the same way every time: the LAST spelling in the layer's own order
 * wins and the earlier ones are dropped, which is what {@link readEnv} reports.
 */
export function overlayEnv(
  base: NodeJS.ProcessEnv,
  overrides: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env = omitEnv(base, Object.keys(overrides), [], platform);
  const spelled = new Map<string, string>();
  for (const [key, value] of Object.entries(overrides)) {
    const folded = foldEnvName(key, platform);
    const earlier = spelled.get(folded);
    if (earlier !== undefined) {
      delete env[earlier];
      spelled.delete(folded);
    }
    if (value === undefined) continue;
    env[key] = value;
    spelled.set(folded, key);
  }
  return env;
}

/**
 * The value `env` holds for `name`, under the platform's name comparison. When
 * an environment spells the name more than once the last spelling wins, the
 * rule {@link overlayEnv} applies, so the answer is the child's.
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
