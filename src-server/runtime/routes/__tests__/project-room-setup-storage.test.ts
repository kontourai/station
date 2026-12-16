import { randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { readMirrorDeployment } from '../project-room-mirror-transport.js';
import {
  installMirrorSetup,
  mirrorSetupPath,
} from '../project-room-setup-storage.js';

const temp = trackTempDirs();
function fixture() {
  const parent = realpathSync(temp('project-room-enrollment-'));
  const home = join(parent, 'source');
  mkdirSync(home);
  const config = {
    transfer: {
      operationId: randomUUID(),
      sourceStationId: 'source',
      targetStationId: 'target',
      sourceLocalProjectId: 'here',
      targetLocalProjectId: 'there',
      portableProjectId: 'shared',
    },
    slug: 'project',
    deviceId: 'paired-device',
    targetOrigin: 'https://standby.example.test',
    secret: randomBytes(32).toString('hex'),
  };
  const path = mirrorSetupPath(home);
  return { parent, home, config, path, directory: dirname(path) };
}

describe.skipIf(process.platform === 'win32')(
  'managed Project room enrollment',
  () => {
    test('derives one private sibling per real home without creating it on lookup', () => {
      const { home, parent, config, path, directory } = fixture();
      const alias = join(parent, 'alias');
      symlinkSync(home, alias);
      const second = join(parent, 'standby');
      mkdirSync(second);
      expect(mirrorSetupPath(alias)).toBe(path);
      expect(mirrorSetupPath(second)).not.toBe(path);
      expect(dirname(directory)).toBe(parent);
      expect(basename(directory)).toMatch(
        /^\.station-project-room-[a-f0-9]{64}$/,
      );
      expect(existsSync(directory)).toBe(false);

      expect(installMirrorSetup(alias, config, () => true)).toBe(path);
      expect(readMirrorDeployment(home, mirrorSetupPath(home))).toEqual(config);
      expect(readdirSync(home)).toEqual([]);
      expect(readdirSync(directory)).toEqual([basename(path)]);
      expect(lstatSync(directory).mode & 0o7777).toBe(0o700);
      const stat = lstatSync(path);
      expect(stat.mode & 0o7777).toBe(0o600);
      expect(stat.uid).toBe(process.getuid?.());
      expect(stat.nlink).toBe(1);
      expect(() =>
        installMirrorSetup(home, { ...config, slug: 'changed' }, () => true),
      ).toThrow();
      expect(readMirrorDeployment(home, path)).toEqual(config);
      expect(readdirSync(directory)).toEqual([basename(path)]);
    });

    test('withdrawal before publication leaves neither a visible key nor a staged file', () => {
      const { home, config, path, directory } = fixture();
      expect(() => installMirrorSetup(home, config, () => false)).toThrow();
      expect(existsSync(directory)).toBe(false);
      let staged = false;
      expect(() =>
        installMirrorSetup(home, config, () => {
          if (!existsSync(directory)) return true;
          const [name] = readdirSync(directory);
          const candidate = readMirrorDeployment(home, join(directory, name));
          staged =
            !existsSync(path) &&
            'secret' in candidate &&
            candidate.secret === config.secret;
          return false;
        }),
      ).toThrow();
      expect(staged).toBe(true);
      expect(readdirSync(directory)).toEqual([]);
    });

    test('a competing enrollment that arrives during the last approval wins without clobbering', () => {
      const { home, config, path, directory } = fixture();
      const winner = { ...config, secret: randomBytes(32).toString('hex') };
      expect(() =>
        installMirrorSetup(home, config, () => {
          if (existsSync(directory))
            installMirrorSetup(home, winner, () => true);
          return true;
        }),
      ).toThrow();
      expect(readMirrorDeployment(home, path)).toEqual(winner);
      expect(readdirSync(directory)).toEqual([basename(path)]);
    });

    test('refuses redirected or nonprivate storage without repairing or writing through it', () => {
      const { home, config, path, directory } = fixture();
      symlinkSync(home, directory);
      expect(() => installMirrorSetup(home, config, () => true)).toThrow();
      expect(readdirSync(home)).toEqual([]);
      expect(existsSync(path)).toBe(false);

      const other = fixture();
      mkdirSync(other.directory);
      chmodSync(other.directory, 0o755);
      expect(() =>
        installMirrorSetup(other.home, other.config, () => true),
      ).toThrow();
      expect(lstatSync(other.directory).mode & 0o777).toBe(0o755);
      expect(readdirSync(other.directory)).toEqual([]);
    });

    test('refuses a second link to the staged key created during approval', () => {
      const { home, config, path, directory } = fixture();
      const alias = join(directory, 'other');
      expect(() =>
        installMirrorSetup(home, config, () => {
          if (existsSync(directory)) {
            const [name] = readdirSync(directory);
            linkSync(join(directory, name), alias);
          }
          return true;
        }),
      ).toThrow();
      expect(existsSync(path)).toBe(false);
      expect(readdirSync(directory)).toEqual(['other']);
    });

    test('never follows or replaces a link at the final path', () => {
      const { home, config, path, directory } = fixture();
      mkdirSync(directory, { mode: 0o700 });
      const victim = join(home, 'settings');
      writeFileSync(victim, 'keep');
      symlinkSync(victim, path);
      expect(() => installMirrorSetup(home, config, () => true)).toThrow();
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
      expect(readFileSync(victim, 'utf8')).toBe('keep');
      expect(readdirSync(directory)).toEqual([basename(path)]);
    });

    test('rejects invalid deployments before publishing and suppresses configuration details', () => {
      const { home, config, directory } = fixture();
      expect(() =>
        installMirrorSetup(
          home,
          { ...config, targetOrigin: 'http://unsafe.example.test' },
          () => true,
        ),
      ).toThrow(
        new Error('Cannot install private Project room mirror configuration'),
      );
      expect(readdirSync(directory)).toEqual([]);
      expect(() =>
        installMirrorSetup(
          home,
          { ...config, slug: 'x'.repeat(8192) },
          () => true,
        ),
      ).toThrow();
      expect(readdirSync(directory)).toEqual([]);
    });
  },
);
