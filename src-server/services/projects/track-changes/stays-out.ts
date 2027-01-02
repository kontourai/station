/**
 * What the first snapshot leaves out: by name, and by how a small file begins.
 * A password inside an ordinary file is not found, and the card says so.
 */
import { privateKeyInContent, secretLookingPathReason } from '../git-guards.js';

/** Larger than this stays out: hosts such as GitHub refuse it anyway. */
export const LARGE_FILE_BYTES = 100 * 1024 * 1024;

/** Stores the shared rule doesn't know, by the end of their path. */
const CREDENTIAL_STORES =
  /(?:^|\/)(?:\.docker\/config\.json|\.aws\/(?:credentials|config)|\.azure\/[^/]+|\.config\/(?:gcloud|gh)\/.+|\.gnupg\/.+|\.terraformrc|terraform\.rc|\.terraform\.d\/credentials\.tfrc\.json|[^/]+\.(?:tfvars|kdbx|ovpn|mobileprovision|p8)|\.vault-token|\.pgpass|\.my\.cnf|\.s3cfg|\.boto|application_default_credentials\.json|secrets?\.(?:ya?ml|toml|env|properties|ini|txt)|\.streamlit\/secrets\.toml|config\/master\.key)$/i;

/** Files of this name often hold secrets. */
export function oftenSecret(path: string): boolean {
  return secretLookingPathReason(path) !== null || CREDENTIAL_STORES.test(path);
}

/** Keys that name themselves, beside those `privateKeyInContent` knows. */
const KEY = /^PuTTY-User-Key-File-|^AGE-SECRET-KEY-1/m;

/** `.env.example`, `config.env.sample`: meant to be saved, with no values. */
const TEMPLATE = /(?:^|[./])env[^/]*\.(?:example|sample|template|dist)$/i;
/** A secret's name with a value that is no placeholder. */
const FILLED_IN =
  /^[ \t]*(?:export[ \t]+)?\w*(?:KEY|TOKEN|SECRET|PASS(?:WORD|WD)?|PWD|CREDENTIALS?|PRIVATE|DSN)\w*[ \t]*=[ \t]*["']?(?!["']?[ \t]*(?:#|$)|your|my[-_]|change|replace|insert|enter|example|sample|dummy|fake|test|todo|none|null|true|false|x{3}|\.{3}|\*{3}|<|\$|\{)[^\s"'#]{8,}/im;

/** By how a small file begins: a private key, or a filled-in template. */
export function holdsSecret(path: string, beginning: string): boolean {
  return (
    privateKeyInContent(beginning) ||
    KEY.test(beginning) ||
    (TEMPLATE.test(path) && FILLED_IN.test(beginning))
  );
}

/** What Station itself puts beside the files: a history on its way, or one kept. */
export const OWN_FOLDERS: readonly string[] = ['/.station-history-*/'];
/** One that is being made, or was cut short: nobody has to know of it. */
export const BUILDING = /^\.station-history-new-[0-9a-f]{8}$/;

/** Dependencies, caches and leftovers a tool makes again, as ignore rules. */
export const MADE_AGAIN: readonly string[] = [
  'node_modules/',
  'bower_components/',
  '.venv/',
  'venv/',
  '__pycache__/',
  '.pytest_cache/',
  '.mypy_cache/',
  '.ruff_cache/',
  '.tox/',
  '.next/',
  '.nuxt/',
  '.svelte-kit/',
  '.turbo/',
  '.parcel-cache/',
  '.gradle/',
  '.terraform/',
  'DerivedData/',
  '.DS_Store',
  'Thumbs.db',
];

/** What other version control systems keep in their folders. */
export const OTHER_SYSTEMS: ReadonlySet<string> = new Set([
  '.jj',
  '.hg',
  '.svn',
  '.bzr',
  '.pijul',
  '.sl',
  '_darcs',
  '.fslckout',
  '_FOSSIL_',
  'CVS',
]);

/** An ignore rule for exactly this path; none for a name with a break. */
export function ruleFor(path: string): string[] {
  return /[\r\n]/.test(path)
    ? []
    : [`/${path.replace(/[\\*?[\]! #]/g, '\\$&')}`];
}
