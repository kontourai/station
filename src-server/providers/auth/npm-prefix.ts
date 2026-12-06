/**
 * The folder the person's npm installs global packages into, read without
 * running anything.
 *
 * An installer Station runs gets dedicated, empty npm config files (so no token,
 * registry or script setting of the person's reaches it), which would also drop
 * the one setting that matters here: a `prefix` the person chose, usually a
 * folder they can write to so `npm install -g` needs no `sudo`. Station carries
 * that one setting over, explicitly, and looks in its `bin` folder when it
 * searches for the program afterwards.
 *
 * Sources, in npm's own order of precedence: the `NPM_CONFIG_PREFIX` /
 * `npm_config_prefix` environment variable, the user config (`userconfig`, or
 * `~/.npmrc`), then the global config. Only a plain absolute path is taken: a
 * relative path, a `${VAR}` reference or anything with control characters is
 * ignored, so a line in a config file cannot steer where Station looks.
 */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';

const MAX_CONFIG_BYTES = 64 * 1024;
const CACHE_MS = 5_000;

export interface NpmPrefixSources {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home: string;
  /** Where Node.js is installed, to find the global config beside it. */
  nodeExecutable: string;
  /** Test seam: the text of a file, or undefined. */
  readFile?: (path: string) => string | undefined;
}

function envValue(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== 'win32') return env[name];
  const wanted = name.toUpperCase();
  for (const [key, value] of Object.entries(env))
    if (key.toUpperCase() === wanted) return value;
  return undefined;
}

function readConfigFile(path: string): string | undefined {
  try {
    if (statSync(path).size > MAX_CONFIG_BYTES) return undefined;
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** A plain absolute path, or nothing. `~` stands for the person's home. */
function plainPath(
  raw: string | undefined,
  home: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (!raw) return undefined;
  let value = raw.trim().replace(/^(["'])(.*)\1$/, '$2');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
  if (!value || value.includes('${') || /[\u0000-\u001f]/.test(value))
    return undefined;
  // The platform is the target's, not the host's: a Windows path is judged by
  // the Windows rules wherever this runs.
  const windows = platform === 'win32';
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\'))
    value = (windows ? win32.join : join)(home, value.slice(1));
  if (!(windows ? win32.isAbsolute : isAbsolute)(value)) return undefined;
  return windows ? value : resolve(value);
}

/**
 * A config value as npm reads it (its `ini` reader): a value wrapped in
 * matching quotes is taken as a quoted string; any other value ends at the
 * first `;` or `#` that is not escaped with a backslash, and `\;`, `\#` and
 * `\\` stand for the character itself. Surrounding whitespace goes.
 */
function configValue(raw: string): string {
  const value = raw.trim();
  const quoted =
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"));
  if (quoted) {
    let inner = value;
    if (value.startsWith("'")) inner = value.slice(1, -1);
    try {
      inner = JSON.parse(inner) as string;
    } catch {
      // Not JSON inside the quotes: npm keeps the text as it is.
    }
    return typeof inner === 'string' ? inner : value;
  }
  let escaped = false;
  let text = '';
  for (const character of value) {
    if (escaped) {
      text += '\\;#'.includes(character) ? character : `\\${character}`;
      escaped = false;
    } else if (character === ';' || character === '#') {
      break;
    } else if (character === '\\') {
      escaped = true;
    } else {
      text += character;
    }
  }
  if (escaped) text += '\\';
  return text.trim();
}

/**
 * The value of a top-level `prefix=` line, last one wins as in npm. A key
 * after a `[section]` header belongs to that section, not to npm's settings,
 * so nothing from the first header on counts.
 */
function prefixFromConfig(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  let found: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#'))
      continue;
    if (trimmed.startsWith('[')) break;
    const match = /^prefix\s*=\s*(.*)$/i.exec(trimmed);
    if (match) found = configValue(match[1]);
  }
  return found;
}

export function readNpmPrefix(sources: NpmPrefixSources): string | undefined {
  const { env, platform, home } = sources;
  const read = sources.readFile ?? readConfigFile;
  const fromEnv = plainPath(
    envValue(env, 'npm_config_prefix', platform),
    home,
    platform,
  );
  if (fromEnv) return fromEnv;
  const userConfig =
    envValue(env, 'npm_config_userconfig', platform) ?? join(home, '.npmrc');
  const fromUser = plainPath(
    prefixFromConfig(read(userConfig)),
    home,
    platform,
  );
  if (fromUser) return fromUser;
  const nodeDirectory = dirname(sources.nodeExecutable);
  const globalConfig =
    envValue(env, 'npm_config_globalconfig', platform) ??
    (platform === 'win32'
      ? join(nodeDirectory, 'etc', 'npmrc')
      : join(dirname(nodeDirectory), 'etc', 'npmrc'));
  return plainPath(prefixFromConfig(read(globalConfig)), home, platform);
}

/** Where `npm install -g` puts a program's launcher under that prefix. */
export function npmPrefixBinDirectory(
  prefix: string,
  platform: NodeJS.Platform,
): string {
  return platform === 'win32' ? prefix : join(prefix, 'bin');
}

let cached: { at: number; key: string; prefix: string | undefined } | undefined;

/**
 * The person's prefix now, read at most every few seconds. The cache is for
 * the hot path of a program search; it is dropped the moment what the prefix
 * is read from (the three environment variables, the home folder) changes.
 */
export function currentNpmPrefix(now = Date.now()): string | undefined {
  const home = homedir();
  const key = JSON.stringify([
    home,
    process.env.npm_config_prefix,
    process.env.NPM_CONFIG_PREFIX,
    process.env.npm_config_userconfig,
    process.env.npm_config_globalconfig,
  ]);
  if (cached && cached.key === key && now - cached.at < CACHE_MS)
    return cached.prefix;
  const prefix = readNpmPrefix({
    env: process.env,
    platform: process.platform,
    home,
    nodeExecutable: process.execPath,
  });
  cached = { at: now, key, prefix };
  return prefix;
}
