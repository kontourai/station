/**
 * The environment that makes a git step read no user configuration.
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
