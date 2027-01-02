import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { resolveReviewedRunners } from '../lib/ci-runners.mjs';

const repoRoot = resolve(import.meta.dirname, '../..');

describe('portable release-ring workflow', () => {
  it('attests every portable asset before the single draft assembler uploads it', () => {
    const workflow = readFileSync(
      resolve(repoRoot, '.github/workflows/release.yml'),
      'utf8',
    );

    expect(workflow).toContain('id-token: write');
    expect(workflow).toContain('attestations: write');
    const portableStart = workflow.indexOf('\n  portable:');
    const androidStart = workflow.indexOf('\n  android:', portableStart);
    const portable = workflow.slice(portableStart, androidStart);
    const attestations = [
      ...portable.matchAll(/uses: actions\/attest-build-provenance@([^\s]+)/g),
    ];
    expect(attestations).toHaveLength(1);
    expect(attestations[0]?.[1]).toMatch(/^[0-9a-f]{40}$/);
    expect(portable).toContain('subject-path: release-assets/*');
    const packager = readFileSync(
      resolve(repoRoot, 'scripts/package-portable-release.sh'),
      'utf8',
    );
    expect(packager).toContain('station-release-ring-');
    expect(workflow).not.toContain('workflow_dispatch:');

    const packageIndex = portable.indexOf(
      'scripts/package-portable-release.sh',
    );
    const attestationIndex = attestations[0].index;
    const uploadIndex = workflow.indexOf('gh release upload');
    expect(packageIndex).toBeGreaterThan(-1);
    expect(attestationIndex).toBeGreaterThan(packageIndex);
    expect(uploadIndex).toBeGreaterThan(portableStart + attestationIndex);
    expect(workflow).not.toContain('gh release edit');

    const smoke = readFileSync(
      resolve(repoRoot, '.github/workflows/install-smoke.yml'),
      'utf8',
    );
    const document = load(resolveReviewedRunners(smoke)) as {
      jobs: Record<
        string,
        {
          strategy?: { matrix: { include: Array<{ target: string }> } };
          steps: Array<{ run?: string; env?: Record<string, string> }>;
        }
      >;
    };
    // Stable installs only from prebuilt archives, tried on Linux, macOS and
    // Windows with no Node.js on PATH.
    expect(document.jobs).not.toHaveProperty('install-without-clone');
    expect(
      document.jobs['install-prebuilt-archive'].strategy?.matrix.include.map(
        (leg) => leg.target,
      ),
    ).toEqual(['linux-x64', 'linux-x64', 'darwin-arm64']);
    expect(document.jobs).toHaveProperty('install-ps1-windows');
  });

  it('keeps all native proofs on one runner without turning a failed proof into success', () => {
    const native = load(
      readFileSync(
        resolve(repoRoot, '.github/workflows/desktop-rust.yml'),
        'utf8',
      ),
    ) as {
      jobs: Record<
        string,
        {
          steps: Array<{
            name?: string;
            run?: string;
            if?: string;
            'continue-on-error'?: boolean;
          }>;
        }
      >;
    };
    expect(Object.keys(native.jobs)).toHaveLength(1);
    const steps = Object.values(native.jobs)[0].steps;
    for (const command of [
      'cargo fmt --check --manifest-path src-desktop/Cargo.toml',
      'cargo check --target aarch64-linux-android --lib',
      'node scripts/run-agent-activity-android-unit-tests.mjs --no-daemon',
      'npm run verify:desktop-rust',
    ]) {
      const proof = steps.find((step) => step.run?.includes(command));
      expect(proof, command).toBeDefined();
      expect(proof?.if).toContain('!cancelled()');
      expect(proof?.if).toContain("steps.prerequisites.outcome == 'success'");
      expect(proof?.['continue-on-error']).not.toBe(true);
    }
  });
});
