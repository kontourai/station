import { open, writeFile } from 'node:fs/promises';
import {
  isSetupBundlePlanDigest,
  parseSetupBundle,
  SETUP_BUNDLE_API_PATH,
  SETUP_BUNDLE_MAX_BYTES,
  SETUP_BUNDLE_SUFFIX,
  type SetupBundle,
  type SetupBundleApplyResult,
  type SetupBundlePlan,
} from '@kontourai/station-contracts/setup-bundle';
import {
  configureApiCredential,
  optionalValueFlag,
  parseCoreArgs,
  printJson,
  requestJson,
  requirePositional,
  resolveApiBase,
} from './core-api.js';

async function readBundle(path: string): Promise<SetupBundle> {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > SETUP_BUNDLE_MAX_BYTES)
      throw new Error('Expected a regular Setup Bundle file of at most 1 MiB.');
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read({ buffer: bytes, position: 0 });
    if (bytesRead !== stat.size)
      throw new Error('Setup Bundle file changed during read.');
    let input: unknown;
    try {
      input = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(
          bytes.subarray(0, bytesRead),
        ),
      );
    } catch {
      throw new Error('Expected a UTF-8 JSON Setup Bundle file.');
    }
    return parseSetupBundle(input);
  } finally {
    await file.close();
  }
}

export async function runSetupBundleCommand(args: string[]): Promise<void> {
  const parsed = parseCoreArgs(args);
  const action = requirePositional(parsed, 0, 'setup-bundle action');
  if (action !== 'export' && action !== 'preview' && action !== 'import')
    throw new Error('Use setup-bundle export, preview, or import.');
  const path = requirePositional(parsed, 1, 'Setup Bundle file');
  if (!path.endsWith(SETUP_BUNDLE_SUFFIX))
    throw new Error(`Use a ${SETUP_BUNDLE_SUFFIX} file.`);
  const target = resolveApiBase(parsed);
  configureApiCredential(parsed, target);
  const send = async <T>(body: object) => {
    try {
      return await requestJson<T>(
        target,
        `${SETUP_BUNDLE_API_PATH}/${action}`,
        { method: 'POST', body: JSON.stringify(body) },
      );
    } catch (error) {
      if (
        error instanceof Error &&
        'status' in error &&
        error.status === 404 &&
        !('code' in error)
      )
        throw new Error(
          'This Station does not offer Portable setup bundles. Update the target Station to a version that supports them.',
        );
      throw error;
    }
  };
  if (action === 'export') {
    const name = optionalValueFlag(parsed, 'name');
    if (!name?.trim()) throw new Error('Provide --name for the Setup Bundle.');
    const select = (group: string) =>
      optionalValueFlag(parsed, group)
        ?.split(',')
        .map((value) => value.trim());
    const bundle = parseSetupBundle(
      await send<SetupBundle>({
        name,
        description: optionalValueFlag(parsed, 'description'),
        projects: select('projects'),
        agents: select('agents'),
        skills: select('skills'),
        schedules: select('schedules'),
      }),
    );
    const json = `${JSON.stringify(bundle)}\n`;
    await writeFile(path, json, { flag: 'wx', mode: 0o600 });
    printJson({ file: path });
    return;
  }
  const conflictPolicy = optionalValueFlag(parsed, 'conflict-policy');
  if (
    conflictPolicy !== undefined &&
    conflictPolicy !== 'skip' &&
    conflictPolicy !== 'overwrite'
  )
    throw new Error(
      'Use --conflict-policy=skip or --conflict-policy=overwrite.',
    );
  const expectedPlanDigest = optionalValueFlag(parsed, 'expected-plan-digest');
  if (
    expectedPlanDigest !== undefined &&
    (action !== 'import' || !isSetupBundlePlanDigest(expectedPlanDigest))
  )
    throw new Error(
      'Use --expected-plan-digest with import and a 64-character lowercase hex digest from preview.',
    );
  const plan = await send<SetupBundlePlan | SetupBundleApplyResult>({
    bundle: await readBundle(path),
    conflictPolicy,
    expectedPlanDigest,
    ...(parsed.flags['take-back'] === true ? { takeBack: true } : {}),
  });
  printJson(plan);
  if (action === 'import' && (!('complete' in plan) || !plan.complete))
    throw new Error(
      'Setup Bundle import is incomplete. Review the plan and completed entries.',
    );
}
