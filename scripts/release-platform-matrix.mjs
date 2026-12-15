#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { invokedDirectly } from './lib/module-entry.mjs';

const defaultRoot = resolve(import.meta.dirname, '..');
const CHANNELS = ['development', 'nightly', 'stable'];
const PLATFORMS = [
  'web-portable',
  'macos',
  'windows',
  'linux',
  'android',
  'ios',
];
const CELL_STATES = new Set(['configured', 'gated', 'unsupported']);
const REQUIRED_CELL_FIELDS = [
  'testLane',
  'publicationTarget',
  'updateAuthority',
  'rollbackSource',
];

export function readReleasePlatformMatrix(root = defaultRoot) {
  return JSON.parse(
    readFileSync(resolve(root, 'config/release-platform-matrix.json'), 'utf8'),
  );
}

function workflowJobs(root, file) {
  const parsed = load(
    readFileSync(resolve(root, '.github/workflows', file), 'utf8'),
  );
  return parsed?.jobs ?? {};
}

function buildJobReferences(value) {
  if (typeof value !== 'string' || value.startsWith('local:')) return [];
  return value.split(' and ').map((reference) => {
    const [workflow, job, extra] = reference.split('#');
    return { workflow, job, extra };
  });
}

export function validateReleasePlatformMatrix({
  matrix,
  root = defaultRoot,
  ledger = JSON.parse(
    readFileSync(resolve(root, 'docs/reference/deploy-ledger.json'), 'utf8'),
  ),
}) {
  const errors = [];
  if (matrix?.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  for (const channel of new Set([
    ...Object.keys(matrix?.channels ?? {}),
    ...Object.keys(matrix?.cells ?? {}),
  ])) {
    if (!CHANNELS.includes(channel))
      errors.push(`unsupported release channel ${channel}`);
  }
  for (const channel of CHANNELS) {
    if (!matrix?.channels?.[channel]) errors.push(`missing channel ${channel}`);
  }
  for (const platform of PLATFORMS) {
    const entry = matrix?.platforms?.[platform];
    if (!entry) {
      errors.push(`missing platform ${platform}`);
      continue;
    }
    for (const field of ['artifactIdentity', 'signingRequirement']) {
      if (typeof entry[field] !== 'string' || entry[field].trim() === '') {
        errors.push(`${platform}.${field} must be a non-empty string`);
      }
    }
  }

  const workflowCache = new Map();
  for (const channel of CHANNELS) {
    for (const platform of PLATFORMS) {
      const cell = matrix?.cells?.[channel]?.[platform];
      const label = `${channel}:${platform}`;
      if (!cell) {
        errors.push(`missing cell ${label}`);
        continue;
      }
      if (!CELL_STATES.has(cell.state)) {
        errors.push(`${label}.state is invalid: ${String(cell.state)}`);
      }
      for (const field of REQUIRED_CELL_FIELDS) {
        if (typeof cell[field] !== 'string' || cell[field].trim() === '') {
          errors.push(`${label}.${field} must be a non-empty string`);
        }
      }
      if (cell.state === 'configured' && !cell.buildJob) {
        errors.push(`${label} is configured but has no buildJob`);
      }
      if (
        platform === 'ios' &&
        ['nightly', 'stable'].includes(channel) &&
        cell.state === 'configured'
      ) {
        if (
          typeof cell.iconSource !== 'string' ||
          !cell.iconSource.startsWith('src-desktop/icons/') ||
          !existsSync(resolve(root, cell.iconSource))
        ) {
          errors.push(`${label}.iconSource must name a checked-in iOS icon`);
        }
      }
      for (const reference of buildJobReferences(cell.buildJob)) {
        if (!reference.workflow || !reference.job || reference.extra) {
          errors.push(`${label}.buildJob is malformed: ${cell.buildJob}`);
          continue;
        }
        let jobs = workflowCache.get(reference.workflow);
        if (!jobs) {
          try {
            jobs = workflowJobs(root, reference.workflow);
            workflowCache.set(reference.workflow, jobs);
          } catch (error) {
            errors.push(
              `${label}.buildJob cannot read ${reference.workflow}: ${error.message}`,
            );
            continue;
          }
        }
        if (!jobs[reference.job]) {
          errors.push(
            `${label}.buildJob references missing ${reference.workflow}#${reference.job}`,
          );
        }
      }

      const evidence = cell.evidence;
      if (
        channel === 'nightly' &&
        ['android', 'linux', 'macos', 'windows'].includes(platform)
      ) {
        // A matrix invariant for the four cohort cells (a matrix edit cannot
        // silently demote either), not a property the cohort derives: the
        // cohort publishes per platform and discloses a partial night (#1774).
        if (cell.requiredForPromotion !== true)
          errors.push(`${label}.requiredForPromotion must be true`);
        if (
          typeof cell.availabilityPolicy !== 'string' ||
          !cell.availabilityPolicy.includes('per-platform-native-cohort') ||
          !cell.availabilityPolicy.includes('NOT_VERIFIED')
        )
          errors.push(
            `${label}.availabilityPolicy must retain the per-platform cohort and fleet boundary`,
          );
      }
      if (evidence?.kind === 'deploy-ledger') {
        const entry = ledger.find(
          (candidate) => candidate.channel === evidence.selector,
        );
        if (!entry) {
          errors.push(
            `${label}.evidence has no deploy-ledger entry for ${String(evidence.selector)}`,
          );
        }
      } else if (evidence?.kind === 'not-verified') {
        if (!evidence.owner || !evidence.reason) {
          errors.push(`${label}.evidence must name an owner and reason`);
        }
      } else if (evidence?.kind === 'unsupported') {
        if (cell.state !== 'unsupported' || !evidence.reason) {
          errors.push(`${label}.unsupported evidence must match cell state`);
        }
      } else {
        errors.push(`${label}.evidence kind is invalid`);
      }
    }
  }
  const iosIcons = ['nightly', 'stable'].map(
    (channel) => matrix?.cells?.[channel]?.ios?.iconSource,
  );
  if (new Set(iosIcons).size !== iosIcons.length)
    errors.push('configured iOS channel iconSource values must be distinct');
  return errors;
}

export function projectReleasePlatformMatrix({ matrix, ledger }) {
  const cells = [];
  for (const channel of CHANNELS) {
    for (const platform of PLATFORMS) {
      const cell = matrix.cells[channel][platform];
      let currentEvidence;
      if (cell.evidence.kind === 'deploy-ledger') {
        const entry = ledger.find(
          (candidate) => candidate.channel === cell.evidence.selector,
        );
        currentEvidence = entry
          ? {
              status: 'VERIFIED',
              sha: entry.sha,
              version: entry.version,
              workflowRunUrl: entry.workflowRunUrl,
              observedAt: entry.timestampUtc,
            }
          : {
              status: 'NOT_VERIFIED',
              owner: '#844',
              reason: `No ${cell.evidence.selector} deploy-ledger entry exists.`,
            };
      } else {
        currentEvidence = {
          status:
            cell.evidence.kind === 'unsupported'
              ? 'UNSUPPORTED'
              : 'NOT_VERIFIED',
          owner: cell.evidence.owner ?? null,
          reason: cell.evidence.reason,
        };
      }
      cells.push({
        channel,
        platform,
        sourceAuthority: matrix.channels[channel].sourceAuthority,
        versionAuthority: matrix.channels[channel].versionAuthority,
        artifactIdentity: matrix.platforms[platform].artifactIdentity,
        signingRequirement: matrix.platforms[platform].signingRequirement,
        ...cell,
        currentEvidence,
      });
    }
  }
  const channelEvidence = CHANNELS.map((channel) => {
    const configured = cells.filter(
      (cell) => cell.channel === channel && cell.state === 'configured',
    );
    const verified = configured.filter(
      (cell) => cell.currentEvidence.status === 'VERIFIED',
    );
    const shas = [...new Set(verified.map((cell) => cell.currentEvidence.sha))];
    const complete =
      configured.length > 0 &&
      verified.length === configured.length &&
      shas.length === 1;
    const gated = cells.filter(
      (cell) => cell.channel === channel && cell.state === 'gated',
    );
    return {
      channel,
      status: complete
        ? gated.length > 0
          ? 'AVAILABLE_CONFIGURED_SUBSET'
          : 'VERIFIED'
        : 'NOT_VERIFIED',
      sourceSha: complete ? shas[0] : null,
      configuredPlatforms: configured.map((cell) => cell.platform),
      verifiedPlatforms: verified.map((cell) => cell.platform),
      observedShas: shas,
      reason: complete
        ? gated.length > 0
          ? `Provider-backed receipts cover the configured subset only; ${gated.map((cell) => cell.platform).join(', ')} remain NOT_VERIFIED.`
          : null
        : shas.length > 1
          ? `Configured ${channel} receipts disagree on source SHA.`
          : `${verified.length}/${configured.length} configured ${channel} cells have provider-backed receipts.`,
    };
  });
  return { schemaVersion: 1, channelEvidence, cells };
}

export function main(argv = process.argv.slice(2), root = defaultRoot) {
  const matrix = readReleasePlatformMatrix(root);
  const ledger = JSON.parse(
    readFileSync(resolve(root, 'docs/reference/deploy-ledger.json'), 'utf8'),
  );
  const errors = validateReleasePlatformMatrix({ matrix, root, ledger });
  if (errors.length > 0) {
    throw new Error(
      `release platform matrix is invalid:\n- ${errors.join('\n- ')}`,
    );
  }
  if (argv.includes('--project')) {
    const projection = `${JSON.stringify(
      projectReleasePlatformMatrix({ matrix, ledger }),
      null,
      2,
    )}\n`;
    const outputAt = argv.indexOf('--output');
    if (outputAt >= 0) {
      const output = argv[outputAt + 1];
      if (!output) throw new Error('--output requires a path');
      writeFileSync(resolve(root, output), projection);
    } else {
      process.stdout.write(projection);
    }
  } else {
    process.stdout.write('release platform matrix: valid\n');
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
