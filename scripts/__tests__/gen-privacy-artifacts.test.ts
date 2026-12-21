import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { PRIVACY_RENDERED_ARTIFACTS } from '../../src-server/services/privacy-inventory.js';
import {
  stalePrivacyArtifacts,
  writePrivacyArtifacts,
} from '../gen-privacy-artifacts.js';

const makeTempDir = trackTempDirs();
const ARTIFACTS = Object.entries(PRIVACY_RENDERED_ARTIFACTS);
const POLICY = 'docs/privacy-policy.md';

function writeArtifact(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

describe('gen-privacy-artifacts (#5821)', () => {
  test('the committed checkout matches the render', () => {
    expect(stalePrivacyArtifacts()).toEqual([]);
  });

  test('regenerates a hand-edited policy from the inventory and leaves current artifacts alone', () => {
    const root = makeTempDir('station-privacy-artifacts-');
    for (const [path, rendered] of ARTIFACTS)
      writeArtifact(root, path, rendered);
    writeArtifact(
      root,
      POLICY,
      PRIVACY_RENDERED_ARTIFACTS[POLICY].replace(
        'the chosen Provider or engine',
        'the chosen Model connection or engine',
      ),
    );

    expect(stalePrivacyArtifacts(root)).toEqual([POLICY]);
    expect(writePrivacyArtifacts(root)).toEqual([POLICY]);
    expect(readFileSync(join(root, POLICY), 'utf8')).toBe(
      PRIVACY_RENDERED_ARTIFACTS[POLICY],
    );
    expect(stalePrivacyArtifacts(root)).toEqual([]);
  });

  test('a missing artifact is stale and is written', () => {
    const root = makeTempDir('station-privacy-artifacts-');
    mkdirSync(join(root, 'docs/reference'), { recursive: true });
    mkdirSync(join(root, 'src-desktop/gen/apple'), { recursive: true });

    expect(stalePrivacyArtifacts(root).sort()).toEqual(
      ARTIFACTS.map(([path]) => path).sort(),
    );
    writePrivacyArtifacts(root);
    expect(stalePrivacyArtifacts(root)).toEqual([]);
  });
});
