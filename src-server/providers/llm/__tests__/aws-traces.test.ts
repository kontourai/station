import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { hasLocalAwsCredentials } from '../aws-traces.js';

const makeTempDir = trackTempDirs();

function homeWith(files: Record<string, string>): string {
  const home = makeTempDir('station-aws-traces-');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(home, path, '..'), { recursive: true });
    writeFileSync(join(home, path), content);
  }
  return home;
}

describe('a local trace of AWS credentials', () => {
  test.each([
    ['saved credentials', { '.aws/credentials': '[default]' }],
    ['a sign-in with SSO', { '.aws/sso/cache/a1.json': '{}' }],
    ['a sign-in with `aws login`', { '.aws/login/cache/a1.json': '{}' }],
  ])('is %s', async (_, files) => {
    expect(await hasLocalAwsCredentials({}, homeWith(files))).toBe(true);
  });

  test.each([
    [{ AWS_ACCESS_KEY_ID: 'stand-in', AWS_SECRET_ACCESS_KEY: 'stand-in' }],
    [{ AWS_PROFILE: 'work' }],
    [{ AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/v2/credentials/1' }],
  ])('is %o in the environment', async (env) => {
    expect(await hasLocalAwsCredentials(env, homeWith({}))).toBe(true);
  });

  test('is a credentials file named in the environment', async () => {
    const home = homeWith({ 'elsewhere/keys': '[default]' });
    const env = { AWS_SHARED_CREDENTIALS_FILE: join(home, 'elsewhere/keys') };
    expect(await hasLocalAwsCredentials(env, home)).toBe(true);
  });

  test.each([
    ['nothing', {}],
    ['an empty file', { '.aws/credentials': '' }],
    ['a region alone', { '.aws/config': '[default]\nregion = eu-west-1' }],
  ])('is not %s', async (_, files) => {
    expect(
      await hasLocalAwsCredentials(
        { AWS_ACCESS_KEY_ID: 'half of a key', AWS_REGION: 'eu-west-1' },
        homeWith(files),
      ),
    ).toBe(false);
  });
});
