import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';
import { readBoundedRegularFileSync } from '@kontourai/station-shared/regular-file';
import {
  configureApiCredential,
  optionalValueFlag,
  parseCoreArgs,
  printJson,
  requestJson,
  resolveApiBaseDetailed,
} from './core-api.js';
import { INVOKED_CWD } from './helpers.js';
import { previewReviewRestore } from './install.js';
import { planCopy, writeCopy } from './review-copy.js';
import { checkReviewIdentity, reviewParts } from './review-merge.js';

const localPath = (path: string) => resolve(INVOKED_CWD, path);
const origin =
  'Local copy. Author and lineage are supplied by the package. No publisher verification or trust transfers. Built-in panes come from Station.';

function binding(file?: string) {
  if (!file) return undefined;
  const text = readBoundedRegularFileSync(localPath(file), 64 * 1024);
  if (!text) throw new Error('Expected a local binding up to 64 KiB.');
  return JSON.parse(text);
}

function confirmPlan(plan: object, confirmation?: string) {
  const digest = `sha256:${createHash('sha256').update(JSON.stringify(plan)).digest('hex')}`;
  if (!confirmation) {
    printJson({ ...plan, confirm: digest });
    return false;
  }
  if (confirmation !== digest)
    throw new Error(
      'Review changed or confirmation does not match. Preview again.',
    );
  return true;
}

export async function runPluginShare(
  action: 'share' | 'restore-review',
  args: string[],
) {
  const parsed = parseCoreArgs(args);
  const flag = (key: string) => optionalValueFlag(parsed, key);
  const allowed =
    action === 'share'
      ? [
          'binding',
          'parts',
          'out',
          'name',
          'version',
          'base',
          'upstream',
          'take',
        ]
      : ['replace'];
  allowed.push('confirm', 'credential');
  if (
    parsed.positionals.length !== 1 ||
    args.filter((arg) => arg.startsWith('--')).length !==
      Object.keys(parsed.flags).length ||
    Object.keys(parsed.flags).some(
      (key) =>
        !allowed.includes(key) || parsed.repeatedFlags[key]?.length !== 1,
    )
  )
    throw new Error(
      `Expected one package and supported --key=value options for plugin ${action}.`,
    );
  const base = flag('base'),
    upstream = flag('upstream'),
    take = flag('take');
  if ((base || upstream || take) && !(base && upstream))
    throw new Error('Compare with both --base and --upstream.');
  // Here --base names the original review directory, never a Station home.
  const { base: _reviewBase, ...targetFlags } = parsed.flags;
  const target = resolveApiBaseDetailed({ ...parsed, flags: targetFlags });
  if (target.source !== 'active-local' && target.source !== 'loopback')
    throw new Error('Use the active local Station for review transfer.');
  configureApiCredential(parsed, target.apiBase);
  const previews = await requestJson<{ id: string; enabled: boolean }[]>(
    target.apiBase,
    '/api/feature-previews',
  );
  if (
    !Array.isArray(previews) ||
    !previews.some(
      (item) => item.id === 'setup-bundles' && item.enabled === true,
    )
  )
    throw new Error(
      'Enable Portable setup bundles in Settings → Advanced → Feature previews first.',
    );

  const source = localPath(parsed.positionals[0]);
  const input = inspectPluginReview(source, binding(flag('binding')));
  const confirm = flag('confirm');
  if (action === 'restore-review') {
    if (readdirSync(source).includes('.git'))
      throw new Error('Restore from a reviewed copy without Git metadata.');
    const replace = flag('replace');
    const previous = replace
      ? inspectPluginReview(localPath(replace))
      : undefined;
    if (previous)
      checkReviewIdentity(reviewParts(input), reviewParts(previous));
    const { previewed, expected, apply } = await previewReviewRestore(
      source,
      parsed,
      target,
    );
    if (
      previewed.inertReviewId !== input.source.id ||
      previewed.contentDigest !== input.source.packageDigest ||
      previewed.manifest?.name !== input.source.name
    )
      throw new Error('Staged review differs from local inspection.');
    if (
      expected?.artifact.digest !== previous?.source.packageDigest ||
      (expected && expected.installation !== input.source.name)
    )
      throw new Error(
        'Installation changed or same name already installed. Supply the exact previous copy with --replace or choose another name.',
      );
    const plan = {
      action,
      origin,
      localSource: realpathSync(source),
      source: input.source,
      manifest: input.manifest,
      skills: input.skills,
      station: target.apiBase,
      expected,
      grantRevision: previewed.grantRevision,
      registryTrustRevision: previewed.registryTrustRevision,
      permissions: previewed.permissions,
      dependencies: previewed.dependencies,
      effect:
        'Install inactive. No Agent assignment, schedule, grant or saved view. Finish running turns before changing or removing the review. Station reloads Agents. Local copies and saved work remain.',
    };
    if (confirmPlan(plan, confirm)) await apply();
    return;
  }

  const parts = flag('parts');
  if (!parts) throw new Error('Choose --parts=all or --parts=order,...');
  const out = flag('out');
  if (Boolean(out) !== Boolean(confirm))
    throw new Error(
      'Preview first. Supply both --out and --confirm to write a copy.',
    );
  const update =
    base && upstream
      ? {
          base: reviewParts(inspectPluginReview(localPath(base))),
          upstream: reviewParts(inspectPluginReview(localPath(upstream))),
          take: take?.split(',') ?? [],
        }
      : undefined;
  const copy = planCopy(
    reviewParts(input),
    parts.split(','),
    flag('name'),
    flag('version'),
    update,
  );
  const plan = {
    action,
    origin,
    ...copy,
    upstreamDigest: update?.upstream.source.packageDigest,
    edits: input.changes.map((item) => item.key),
    warning:
      'Read every outgoing string and Skill. Remove private names, notes, instructions and identifiers before confirming. Only the manifest and listed Skill text leave in the copy.',
  };
  if (!confirmPlan(plan, confirm) || !out) return;
  const directory = localPath(out);
  const parent = realpathSync(dirname(directory));
  for (const inputDir of [source, base, upstream]) {
    if (!inputDir) continue;
    const path = relative(realpathSync(localPath(inputDir)), parent);
    if (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
      throw new Error('Write the copy outside every source package.');
  }
  mkdirSync(directory, { mode: 0o700 });
  if (writeCopy(directory, copy) !== copy.packageDigest)
    throw new Error('Written copy differs from preview. Do not share.');
  printJson({ packageDigest: copy.packageDigest });
}
