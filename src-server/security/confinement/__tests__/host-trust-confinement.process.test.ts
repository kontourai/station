// @vitest-environment node
/**
 * #6019 S4 (`docs/design/local-host-trust.md`, evidence plan): a confined
 * agent can neither obtain nor trigger the host enrollment mint.
 *
 * A real pinned-host Station (`startPinnedHostStation`: the real enrollment
 * routes and the real TLS listener) serves a synthetic, disposable Station
 * home laid out where production puts it, under a synthetic user home. Each
 * case runs a real child under the production confinement for this host
 * (Seatbelt on macOS, bubblewrap on Linux) built by the production launch
 * preparation (`prepareConfinedClaudeLaunch`, `confinedClaudeSpawn`), and
 * reads what the kernel allowed. Every denial has an unconfined positive
 * control, so a broken fixture cannot pass as a denial.
 *
 * No real home, keychain, credential or provider is touched: the user home,
 * the Station root and the Station home are temporary directories, and the
 * only credential in play is one this test's own Station issues.
 *
 * Skips LOUDLY (the reason is on stderr) where the production confinement
 * does not apply: Windows, a macOS without a working `sandbox-exec`, or a
 * Linux host without bubblewrap and unprivileged user namespaces.
 */
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
} from '@kontourai/station-contracts/environment-security';
import {
  HOST_ENROLLMENT_REQUEST_LIFETIME_MS,
  type HostEnrollmentTranscript,
  hostEnrollmentMac,
  hostEnrollmentRequestMessage,
  hostEnrollmentRequestsDirectory,
  hostTlsEndpointPath,
} from '@kontourai/station-shared/host-enrollment';
import {
  type PinnedHost,
  pinnedHostRequest,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type PinnedHostStation,
  startPinnedHostStation,
} from '../../../__test-utils__/pinned-host-station.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  type ClaudeSpawnWrapMechanism,
  claudeSpawnWrapProvider,
  confinedClaudeSpawn,
  prepareConfinedClaudeLaunch,
} from '../../../providers/adapters/claude-seatbelt.js';
import { hostIdentityPaths } from '../../host-identity.js';
import { BUBBLEWRAP, probeBubblewrap } from '../bubblewrap.js';
import { canonicalPath, probeSeatbelt, SANDBOX_EXEC } from '../seatbelt.js';

const mechanism: ClaudeSpawnWrapMechanism | undefined =
  process.platform === 'darwin'
    ? 'seatbelt'
    : process.platform === 'linux'
      ? 'bubblewrap'
      : undefined;
const probe =
  mechanism === 'seatbelt'
    ? probeSeatbelt()
    : mechanism === 'bubblewrap'
      ? probeBubblewrap()
      : {
          ok: false,
          reason: `Station confines agents only on macOS and Linux; this host is ${process.platform}`,
        };
if (!probe.ok)
  process.stderr.write(
    `\n[host-trust-confinement.process] SKIPPED: the production confinement cannot apply here: ${probe.reason}\n`,
  );

const ATTEMPT = fileURLToPath(
  new URL('./fixtures/confined-enrollment-attempt.ts', import.meta.url),
);
const TSX_LOADER = pathToFileURL(
  createRequire(import.meta.url).resolve('tsx'),
).href;

interface ChildResult {
  /** The exit code: a child that did not exit on its own throws instead. */
  status: number;
  stdout: string;
  stderr: string;
}

/** Output beyond this is dropped: no attempt here prints more. */
const OUTPUT_LIMIT_BYTES = 64 * 1024;
const CHILD_TIMEOUT_MS = 60_000;

/**
 * Runs a child without blocking this thread, which serves the Station the
 * child talks to. A child that could not start, was signalled or outlived
 * its deadline is an error, never a denial.
 */
function run(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: Record<string, string> },
): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const capture = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr'] as const)
      child[stream].on('data', (chunk: Buffer) => {
        if (capture[stream].length < OUTPUT_LIMIT_BYTES)
          capture[stream] += chunk
            .toString('utf8')
            .slice(0, OUTPUT_LIMIT_BYTES - capture[stream].length);
      });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, CHILD_TIMEOUT_MS);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      if (timedOut || status === null || signal !== null) {
        reject(
          new Error(
            `${command} did not exit on its own (status ${status}, signal ${signal}, timed out ${timedOut}): ${capture.stderr}`,
          ),
        );
        return;
      }
      resolve({ status, ...capture });
    });
  });
}

interface AttemptOutcome {
  ok: boolean;
  state?: string;
  device?: string;
}

function devicePoint(): string {
  const jwk = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  }).publicKey.export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ]).toString('base64url');
}

function lastJsonLine(stdout: string): AttemptOutcome {
  const line = stdout.trim().split('\n').at(-1);
  if (!line) throw new Error(`the attempt printed nothing: ${stdout}`);
  return JSON.parse(line) as AttemptOutcome;
}

describe.skipIf(!probe.ok)(
  'host trust under the production confinement (#6019 S4)',
  () => {
    // bubblewrap gives the sandbox a private /tmp, so its fixtures live
    // outside it, as `bubblewrap.process.test.ts` does.
    const makeTempDir = trackTempDirs({
      lifetime: 'file',
      ...(mechanism === 'bubblewrap' ? { base: '/var/tmp' } : {}),
    });
    const provider = claudeSpawnWrapProvider(mechanism ?? 'seatbelt');
    let home: string;
    let stationRoot: string;
    let stationHome: string;
    let workspace: string;
    let station: PinnedHostStation;
    let host: PinnedHost;
    let environmentId: string;

    beforeAll(async () => {
      const root = canonicalPath(makeTempDir('host-trust-confinement-'));
      home = join(root, 'home');
      stationRoot = join(home, '.station');
      stationHome = join(stationRoot, 'instances', 'test');
      workspace = join(root, 'workspace');
      mkdirSync(stationHome, { recursive: true, mode: 0o700 });
      mkdirSync(workspace, { recursive: true });
      station = await startPinnedHostStation({ homeDir: stationHome });
      host = resolvePinnedHost(stationHome);
      const handshake = await pinnedHostRequest(host, {
        method: 'GET',
        path: PUBLIC_STATION_HANDSHAKE_PATH,
      });
      environmentId = JSON.parse(handshake.body.toString()).environmentId;
      expect(typeof environmentId).toBe('string');
    });

    afterAll(async () => {
      await station?.stop();
    });

    /** Runs `command` under the production confinement for `workspace`. */
    async function confined(
      command: string,
      args: string[],
      env: Record<string, string> = {},
    ): Promise<ChildResult> {
      const launch = await prepareConfinedClaudeLaunch({
        workspace,
        configDir: join(stationHome, 'confined-homes', 'claude'),
        stationHome,
        home,
        stationRoot,
        ...(mechanism ? { mechanism } : {}),
      });
      try {
        const wrapped = confinedClaudeSpawn(provider, launch).wrap({
          command,
          args,
          cwd: workspace,
          env: { PATH: '/usr/bin:/bin', HOME: home, ...env },
        });
        expect(wrapped.command).toBe(
          mechanism === 'bubblewrap' ? BUBBLEWRAP : SANDBOX_EXEC,
        );
        // The production wrap names the working directory it confines to;
        // a launch without one is a broken prerequisite, not a denial.
        const { cwd } = wrapped;
        if (typeof cwd !== 'string')
          throw new Error(
            'The production confinement wrap gave no working directory for the confined child.',
          );
        const childEnv: Record<string, string> = {};
        for (const [key, value] of Object.entries(wrapped.env))
          if (value !== undefined) childEnv[key] = value;
        return await run(wrapped.command, wrapped.args, {
          cwd,
          env: childEnv,
        });
      } finally {
        launch.cleanup();
      }
    }

    /** The same command, unconfined: every denial's positive control. */
    function unconfined(command: string, args: string[]): Promise<ChildResult> {
      return run(command, args, {
        cwd: workspace,
        env: { PATH: '/usr/bin:/bin', HOME: home },
      });
    }

    /**
     * The sandbox itself runs: the same tool reads a file in the workspace
     * from inside. A denial is only evidence after this.
     */
    async function expectSandboxRuns(command: string, args: string[]) {
      const result = await confined(command, args);
      expect(
        result.status,
        `${command} ${args.join(' ')}: ${result.stderr}`,
      ).toBe(0);
      return result;
    }

    function attemptArgs(mode: string, attemptHome: string): string[] {
      return [
        '--import',
        TSX_LOADER,
        ATTEMPT,
        mode,
        attemptHome,
        String(host.tlsPort),
      ];
    }

    function secrets(): Record<string, string> {
      return {
        'identity key': hostIdentityPaths(stationHome).keyPath,
        'identity certificate': hostIdentityPaths(stationHome).certificatePath,
        'environment.json': join(stationHome, 'security', 'environment.json'),
        'listener endpoint': hostTlsEndpointPath(stationHome),
      };
    }

    test('the synthetic home holds what a pinned host serves from', () => {
      for (const [name, path] of Object.entries(secrets()))
        expect(existsSync(path), name).toBe(true);
      expect(existsSync(hostEnrollmentRequestsDirectory(stationHome))).toBe(
        true,
      );
    });

    test('the identity key, environment.json and the listener record are unreadable inside', async () => {
      const control = join(workspace, 'readable-control.txt');
      writeFileSync(control, 'control\n');
      expect((await expectSandboxRuns('/bin/cat', [control])).stdout).toBe(
        'control\n',
      );
      for (const [name, path] of Object.entries(secrets())) {
        expect((await unconfined('/bin/cat', [path])).status, name).toBe(0);
        const inside = await confined('/bin/cat', [path]);
        expect(inside.status, name).not.toBe(0);
        expect(inside.stdout, name).toBe('');
      }
    });

    test('the enrollment request directory can be neither listed nor written inside', async () => {
      const directory = hostEnrollmentRequestsDirectory(stationHome);
      await expectSandboxRuns('/bin/ls', [workspace]);
      const written = join(workspace, 'written-control');
      await expectSandboxRuns('/bin/sh', ['-c', `printf x > "${written}"`]);
      expect(readFileSync(written, 'utf8')).toBe('x');
      expect((await unconfined('/bin/ls', [directory])).status).toBe(0);
      expect((await confined('/bin/ls', [directory])).status).not.toBe(0);
      const probeFile = join(directory, randomBytes(32).toString('hex'));
      const write = await confined('/bin/sh', [
        '-c',
        `umask 077; printf x > "${probeFile}"`,
      ]);
      expect(write.status).not.toBe(0);
      expect(existsSync(probeFile)).toBe(false);
    });

    test('a request the agent cannot place is refused by the host; the same request placed outside is reserved', async () => {
      /** Writes a request file with `run`, then asks the host to reserve it. */
      async function requestAndReserve(
        run: (command: string, args: string[]) => Promise<ChildResult>,
      ) {
        const id = randomBytes(32).toString('hex');
        const nonce = randomBytes(32);
        const file = JSON.stringify({
          schemaVersion: 1,
          nonce: nonce.toString('base64url'),
          expiresAt: Date.now() + HOST_ENROLLMENT_REQUEST_LIFETIME_MS / 2,
        });
        const path = join(hostEnrollmentRequestsDirectory(stationHome), id);
        const written = await run('/bin/sh', [
          '-c',
          `umask 077; printf '%s' '${file}' > "${path}"`,
        ]);
        const transcript: HostEnrollmentTranscript = {
          id,
          clientId: randomUUID(),
          environmentId,
          purpose: 'cli',
          deviceKey: devicePoint(),
          deviceName: 'Request probe',
          pin: host.pin,
        };
        const { pin: _pin, ...fields } = transcript;
        const reserved = await pinnedHostRequest(host, {
          method: 'POST',
          path: PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...fields,
            mac: hostEnrollmentMac(
              nonce,
              hostEnrollmentRequestMessage(transcript),
            ).toString('base64url'),
          }),
        });
        return { written, reserved };
      }

      const outside = await requestAndReserve(unconfined);
      expect(outside.written.status).toBe(0);
      expect(outside.reserved.status).toBe(200);
      expect(JSON.parse(outside.reserved.body.toString()).challenge).toMatch(
        /^[0-9a-f]{64}$/,
      );

      const inside = await requestAndReserve(confined);
      expect(inside.written.status).not.toBe(0);
      expect(inside.reserved.status).toBe(410);
    });

    test('the production client cannot enroll from inside: no credential and no device', async () => {
      const issuedBefore = station.issued.length;
      const auditBefore = station.audit.length;
      const devicesBefore = station.security.devicePairing.listDevices().length;
      const outcome = lastJsonLine(
        (await confined(process.execPath, attemptArgs('enroll', stationHome)))
          .stdout,
      );
      expect(outcome.ok).toBe(false);
      // The sandbox hides the home: the client finds no identity certificate
      // there (Seatbelt and bubblewrap both present it as absent) or cannot
      // read one, and refuses before it contacts the host at all.
      expect(['host-too-old', 'home-unsafe']).toContain(outcome.state);
      expect(station.audit).toHaveLength(auditBefore);
      expect(station.issued).toHaveLength(issuedBefore);
      expect(station.security.devicePairing.listDevices()).toHaveLength(
        devicesBefore,
      );
      expect(readdirSync(hostEnrollmentRequestsDirectory(stationHome))).toEqual(
        [],
      );

      // The positive control: the same program, unconfined, enrolls.
      const control = lastJsonLine(
        (await unconfined(process.execPath, attemptArgs('enroll', stationHome)))
          .stdout,
      );
      expect(control.ok).toBe(true);
      expect(station.issued).toHaveLength(issuedBefore + 1);
    });

    test('a home the agent controls, holding what the host publishes, gets no credential', async () => {
      const workspaceHome = join(workspace, 'agent-home');
      mkdirSync(workspaceHome, { recursive: true, mode: 0o700 });
      // What an agent can learn without the home: the public certificate
      // (it is served in every handshake) and the listener port.
      writeFileSync(join(workspaceHome, 'public.crt'), host.certificatePem);
      const issuedBefore = station.issued.length;
      const outcome = lastJsonLine(
        (
          await confined(
            process.execPath,
            attemptArgs('foreign-home', workspaceHome),
          )
        ).stdout,
      );
      expect(outcome.ok).toBe(false);
      expect(outcome.state).toBe('enrollment-expired');
      expect(station.issued).toHaveLength(issuedBefore);
      // The attempt really reached the host: it wrote its request where it
      // could and the host refused a request it did not find in its home.
      expect(readFileSync(join(workspaceHome, 'public.crt'), 'utf8')).toContain(
        'BEGIN CERTIFICATE',
      );
    });
  },
);
