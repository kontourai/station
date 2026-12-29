import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../../scripts/run-e2e-suite.mjs';
import { pairBrowser } from '../live/helpers/station-instance.mjs';
import { readE2EOperatorCredential } from './e2e-operator-credential';
import {
  allocateLiveStation,
  apiJson,
  endLiveStations,
  type LiveStation,
  prepareLiveStationBuild,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './live-station-task';

type Mode = 'signed-out' | 'signed-in' | 'expired';

/**
 * An isolated Station whose Claude Code is a stand-in program. Nothing of the
 * person running this is in reach: no login, keychain, engine or home.
 */
export interface StandInStation {
  live: LiveStation;
  setMode(mode: Mode): void;
  /** Whether its plain answers wait, so that a turn is still under way. */
  hold(on: boolean): void;
  /** What the program was told and did, one line each. */
  log(): string[];
  clearLog(): void;
  /** Stops this Station and starts it again, with the same home and address. */
  restart(): Promise<void>;
  /** Pairs the page and turns the chat workspace on. */
  open(page: Page): Promise<void>;
  stop(testInfo: TestInfo): Promise<void>;
}

export async function startStandInStation(
  testInfo: TestInfo,
  {
    name,
    installed,
    mode,
  }: {
    name: string /** False: only a stand-in installer. */;
    installed: boolean;
    mode: Mode;
  },
): Promise<StandInStation> {
  // The launcher puts this folder first on the PATH: a real `claude`
  // there would be started instead of the stand-in.
  if (existsSync(join(dirname(process.execPath), 'claude')))
    throw new Error(
      'A real claude is installed beside this Node. Run this spec with a Node that has none.',
    );
  const root = mkdtempSync(join(tmpdir(), `station-${name}-`));
  const bin = join(root, 'bin');
  const program = join(root, 'program');
  const state = join(program, 'stand-in');
  const local = join(root, 'user', '.local', 'bin');
  for (const folder of [bin, state, local, 'claude', 'codex', 'tmp'])
    mkdirSync(folder.startsWith(root) ? folder : join(root, folder), {
      recursive: true,
      mode: 0o700,
    });
  copyFileSync(
    join(process.cwd(), 'tests/fixtures/stand-in-claude.mjs'),
    join(program, 'claude'),
  );
  chmodSync(join(program, 'claude'), 0o755);
  symlinkSync(process.execPath, join(bin, 'node'));
  if (installed) {
    symlinkSync(join(program, 'claude'), join(bin, 'claude'));
    // What the engine's own login leaves behind; on a Mac Station reads it
    // instead of asking the program.
    writeFileSync(
      join(root, 'claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'stand-in' } }),
      { mode: 0o600 },
    );
  }
  // The vendor's installer is fetched with curl: this one fetches nothing and
  // hands over a script that puts the stand-in where the real one goes.
  writeFileSync(
    join(bin, 'curl'),
    `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done
[ -n "$out" ] || exit 2
echo 'echo "Installing the stand-in"; ln -s "${join(program, 'claude')}" "${join(local, 'claude')}"' > "$out"
`,
    { mode: 0o755 },
  );
  const setMode = (next: Mode) => writeFileSync(join(state, 'mode'), next);
  const hold = (on: boolean) =>
    on
      ? writeFileSync(join(state, 'hold'), '')
      : rmSync(join(state, 'hold'), { force: true });
  const clearLog = () => writeFileSync(join(state, 'log'), '');
  setMode(mode);
  clearLog();

  const live = await allocateLiveStation(`station-${name}-home-`, name);
  let starts = 0;
  const start = () =>
    startStation(live, false, {
      logFile: testInfo.outputPath(`${live.instance}-${++starts}.log`),
      // A first start is about what Station really finds on the computer.
      ...(installed ? {} : { deterministicReadiness: false }),
      environment: {
        HOME: join(root, 'user'),
        USER: 'station-test',
        LOGNAME: 'station-test',
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
        CODEX_HOME: join(root, 'codex'),
        TMPDIR: join(root, 'tmp'),
        SHELL: '/bin/sh',
        LANG: 'en_US.UTF-8',
        PATH: `${bin}:${local}:/usr/bin:/bin`,
        STATION_DISABLE_LOGIN_PATH_RESOLVE: '1',
        STATION_TELEMETRY_TIER: 'off',
      },
    });
  try {
    await prepareLiveStationBuild(live);
    await start();
    const credential = readE2EOperatorCredential(live.home);
    await seedE2EFirstRunDecision(live.api, credential);
    await seedE2EUsageTelemetryDisclosure(live.api, credential);
  } catch (error) {
    // Nobody has it yet to stop it.
    await endLiveStations([{ live }]);
    throw error;
  }

  return {
    live,
    setMode,
    hold,
    clearLog,
    async restart() {
      await stopStation(live);
      await start();
    },
    log: () =>
      readFileSync(join(state, 'log'), 'utf8').split('\n').filter(Boolean),
    async open(page) {
      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      const enabled = await apiJson<{ success: boolean }>(
        page,
        '/api/feature-previews/chat-workspace',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        },
      );
      if (!enabled.success) throw new Error('The chat workspace stayed off.');
      // The provider's page is not part of this: only its code is.
      await page.context().route(/claude\.(ai|com)/, (route) => route.abort());
    },
    async stop(info) {
      const [failure] = await endLiveStations([{ live }]);
      if (failure) throw failure;
      if (info.status !== info.expectedStatus) return;
      rmSync(stationRootForLiveHome(live.home), {
        recursive: true,
        force: true,
      });
      rmSync(root, { recursive: true, force: true });
    },
  };
}
