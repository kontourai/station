import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  createConformanceReport,
  renderConformanceMatrix,
  serializeConformanceReport,
} from '@kontourai/conduit';
import { createStationFrameworkConduitAdapter } from '../src-server/runtime/frameworks/conduit-framework-adapter';
import { readPnpmLock } from './lib/pnpm-lockfile.mjs';

const root = resolve(import.meta.dirname, '..');
const lock = readPnpmLock(root);
const importer = lock.importers['.'];
const dependencies = { ...importer.dependencies, ...importer.devDependencies };
const installedVersion = (name) => {
  const version = dependencies[name]?.version?.split('(')[0];
  if (!version) throw new Error(`Missing installed version for ${name}`);
  return version;
};

const conduitVersion = installedVersion('@kontourai/conduit');
const report = await createConformanceReport([
  {
    adapter: createStationFrameworkConduitAdapter('strands'),
    evidenceScope: 'host-bound',
    adapterVersion: conduitVersion,
    hostId: 'station-strands',
    hostVersion: installedVersion('@strands-agents/sdk'),
    limitations: [
      'IAgentHooks does not expose session-start or before-model',
      'message persistence is synchronized after invocation',
      'stop is projected from AfterInvocationEvent',
    ],
  },
  {
    adapter: createStationFrameworkConduitAdapter('voltagent'),
    evidenceScope: 'host-bound',
    adapterVersion: conduitVersion,
    hostId: 'station-voltagent',
    hostVersion: installedVersion('@voltagent/core'),
    limitations: [
      'IAgentHooks does not expose session-start or before-model',
      'stop is projected from the existing onEnd hook',
    ],
  },
  {
    adapter: createStationFrameworkConduitAdapter('ai-sdk'),
    evidenceScope: 'host-bound',
    adapterVersion: conduitVersion,
    hostId: 'station-ai-sdk',
    hostVersion: installedVersion('ai'),
    limitations: [
      'IAgentHooks does not expose session-start or before-model',
      "after-tool runs per tool call in Station's own tool wrapper, not from the SDK's per-step results",
      'provider-executed tools cannot be blocked; the durable journal refuses them in a turn',
      'stop is projected from the end of the Station-owned streamText loop',
    ],
  },
]);

const matrix = renderConformanceMatrix(report).replace(
  '`conformance/host-conformance.json`',
  '`docs/conformance/station-runtime-conformance.json`',
);

const outputs = new Map([
  [
    resolve(root, 'docs/conformance/station-runtime-conformance.json'),
    serializeConformanceReport(report),
  ],
  [
    resolve(root, 'docs/conformance/station-runtime-conformance.md'),
    `${matrix}\nStation application policy, approvals, memory, orchestration, and canonical events remain outside Conduit.\n`,
  ],
]);
const check = process.argv.includes('--check');
for (const [path, content] of outputs) {
  if (check) {
    const current = await readFile(path, 'utf8').catch(() => '');
    if (current !== content) {
      console.error(
        `${path} is stale; run npm run conduit:conformance:generate`,
      );
      process.exitCode = 1;
    }
  } else {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
}
