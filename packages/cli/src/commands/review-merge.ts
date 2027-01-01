import { isDeepStrictEqual } from 'node:util';
import {
  STATION_AGENT_PLUGIN_EXTENSION_ID as namespace,
  type PluginReviewV1,
} from '@kontourai/station-contracts/agent-plugin';
import {
  type inspectPluginReview,
  portableReviewSkill,
} from '@kontourai/station-shared/agent-plugin-review';

type Inspection = ReturnType<typeof inspectPluginReview>;

export function reviewParts(input: Inspection) {
  const review = input.manifest.extensions?.[namespace]?.review;
  if (!review) throw new Error('Missing review');
  const skills = new Map(
    input.skills.map(({ name, text }) => [
      name,
      {
        name,
        requires:
          review.skills.find((skill) => skill.name === name)?.requires ?? [],
        text: portableReviewSkill(text),
      },
    ]),
  );
  return {
    source: input.source,
    license: input.manifest.license,
    lineage: review.lineage ?? [],
    fields: {
      ...input.effective,
      title: input.manifest.extensions?.[namespace]?.title,
      question: review.question,
      setup: review.setup,
    },
    skills,
  };
}

type Parts = ReturnType<typeof reviewParts>;

export function checkReviewIdentity(local: Parts, other: Parts) {
  if (
    local.source.id !== other.source.id ||
    local.source.author !== other.source.author ||
    local.license !== other.license
  )
    throw new Error(
      'Review ID, author or license changed. Inspect as a separate copy.',
    );
}

function addRevision(
  lineage: NonNullable<PluginReviewV1['lineage']>,
  source: Parts['source'],
) {
  const { name, version, packageDigest } = source;
  if (!lineage.some((item) => item.packageDigest === packageDigest))
    lineage.push({ name, version, packageDigest });
}

// A Skill and its dependency declaration move together. Never take even
// non-conflicting changes implicitly, especially newly added roles or Skills.
export function mergeReview(
  local: Parts,
  update?: { base: Parts; upstream: Parts; take: string[] },
) {
  const lineage = [...local.lineage];
  addRevision(lineage, local.source);
  const changes: Array<{
    part: string;
    conflict: boolean;
    choice: 'local' | 'upstream';
  }> = [];
  if (!update) return { lineage, changes };
  const { base, upstream, take } = update;
  checkReviewIdentity(local, base);
  checkReviewIdentity(base, upstream);
  if (
    base.source.name !== upstream.source.name ||
    !lineage.some((item) => item.packageDigest === base.source.packageDigest)
  )
    throw new Error(
      'Expected the recorded base revision and the same upstream package name.',
    );
  const choose = (
    part: string,
    previous: unknown,
    current: unknown,
    incoming: unknown,
  ) => {
    if (isDeepStrictEqual(previous, incoming)) return false;
    const accept = take.includes(part);
    changes.push({
      part,
      conflict:
        !isDeepStrictEqual(previous, current) &&
        !isDeepStrictEqual(current, incoming),
      choice: accept ? 'upstream' : 'local',
    });
    return accept;
  };
  const mergeField = <K extends keyof Parts['fields']>(key: K) => {
    if (choose(key, base.fields[key], local.fields[key], upstream.fields[key]))
      local.fields[key] = upstream.fields[key];
  };
  for (const key of Object.keys(base.fields) as Array<keyof Parts['fields']>)
    mergeField(key);
  for (const name of new Set([
    ...base.skills.keys(),
    ...upstream.skills.keys(),
  ])) {
    const next = upstream.skills.get(name);
    if (
      !choose(
        `skill:${name}`,
        base.skills.get(name),
        local.skills.get(name),
        next,
      )
    )
      continue;
    if (next) local.skills.set(name, next);
    else local.skills.delete(name);
  }
  for (const part of take)
    if (!changes.some((item) => item.part === part))
      throw new Error(`No upstream change for ${part}`);
  if (take.length) addRevision(lineage, upstream.source);
  return { lineage, changes };
}
