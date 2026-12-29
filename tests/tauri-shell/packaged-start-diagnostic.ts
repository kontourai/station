import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DirectWebDriver } from './direct-webdriver.js';

// Debug builds find "node" through a login shell. Keep the runner's filtered
// PATH even if macOS startup files would put a different Node first.
export function packagedShell(directory: string) {
  const env = {
    SHELL: '/bin/zsh',
    ZDOTDIR: directory,
    STATION_TEST_PATH: process.env.PATH ?? '',
  };
  writeFileSync(
    join(directory, '.zshrc'),
    'export PATH="$STATION_TEST_PATH"\n',
    {
      mode: 0o600,
      flag: 'wx',
    },
  );
  const node = execFileSync(env.SHELL, ['-ilc', 'node -p process.execPath'], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    maxBuffer: 8192,
  });
  if (
    node.trim() !== process.execPath ||
    process.versions.node.split('.')[0] !== '24'
  )
    throw new Error('Packaged start requires the runner’s Node 24.');
  return env;
}

// Serialized into the WebView. No closure, raw error, path or line crosses
// WebDriver. A quoted marker and the server's actual refusal are distinct.
export function publicSidecarExit(status: Record<string, unknown>) {
  const detail =
    typeof status.detail === 'string' ? status.detail.slice(0, 81920) : '';
  const major =
    /^Error: Station requires Node\.js 24\.x \(found v(\d{1,3})\.\d+\.\d+\)/mu.exec(
      detail,
    );
  const refusal =
    /(?:^|\n)(STATION_HOME_UPDATE_UNFINISHED|STATION_HOME_RESET_REQUIRED|STATION_HOME_NOT_YOURS|STATION_MANAGED_POLICY_INVALID): [^\S\r\n]*\S/u.exec(
      detail,
    );
  const failure =
    /^(?:Error: |Failed to start Station: )?(TypeError|SyntaxError|ReferenceError|RangeError|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|EADDRINUSE|EACCES|ENOENT|EPERM|ERR_DLOPEN_FAILED)\b/mu.exec(
      detail,
    );
  const { phase, attempt, lastExitCode } = status;
  return {
    phase:
      typeof phase === 'string' &&
      [
        'starting',
        'running',
        'restarting',
        'stopping',
        'failed',
        'stopped',
      ].includes(phase)
        ? phase
        : 'unknown',
    attempt:
      typeof attempt === 'number' &&
      Number.isInteger(attempt) &&
      attempt >= 0 &&
      attempt <= 5
        ? attempt
        : null,
    exit:
      typeof lastExitCode === 'number' &&
      Number.isInteger(lastExitCode) &&
      lastExitCode >= 0 &&
      lastExitCode <= 255
        ? lastExitCode
        : null,
    failClosed: status.failClosed === true,
    refusal: refusal?.[1] ?? null,
    mentionsUpdate: detail.includes('STATION_HOME_UPDATE_UNFINISHED'),
    // WebDriver reserves value.error for protocol failures.
    errorKind: major ? 'unsupported-node' : (failure?.[1] ?? 'unknown'),
    nodeMajor: major ? Number(major[1]) : null,
  };
}

export async function captureSidecarExit(driver: DirectWebDriver) {
  const capture = driver
    .executeAsyncSource<ReturnType<typeof publicSidecarExit> | null, []>(
      `const done = arguments[0];
     const timer = setTimeout(() => done(null), 1500);
     window.__TAURI_INTERNALS__.invoke('bundled_server_status')
       .then(${publicSidecarExit.toString()})
       .then(value => { clearTimeout(timer); done(value); },
             () => { clearTimeout(timer); done(null); });`,
    )
    .catch(() => null);
  // A stalled driver cannot run the WebView's own timer. Let cleanup proceed.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      capture,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 2500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
