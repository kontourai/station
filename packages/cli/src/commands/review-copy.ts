import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AGENT_PLUGIN_MANIFEST_SCHEMA_1_0,
  type AgentPluginManifestV1,
  isAgentPluginName,
  STATION_AGENT_PLUGIN_EXTENSION_ID as namespace,
  type PluginReviewV1,
} from '@kontourai/station-contracts/agent-plugin';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';
import { sanitizeFreeText } from '@kontourai/station-shared/redaction';
import {
  createStationTempDirSync,
  removeStationTempDirSync,
} from '@kontourai/station-shared/temp-dir';
import { mergeReview, type reviewParts } from './review-merge.js';

function checkText(value: unknown) {
  if (
    typeof value === 'string' &&
    (sanitizeFreeText(value, Math.max(1, value.length)) !== value ||
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY|!\[|<\s*(?:img|audio|video|object|iframe)\b|\b(?:attachment|file|data):|\b(?:account|chat|project|session)[-_ ]?id\s*[:=]|\b(?:transcript|private notes?|pending approvals?|grants?|live events?)\s*[:=]|[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/i.test(
        value,
      ))
  )
    throw new Error(
      'Remove credentials, local references, links, attachments or private text from selected parts and preview again.',
    );
  if (value && typeof value === 'object')
    for (const item of Object.values(value)) checkText(item);
}

export function planCopy(
  local: ReturnType<typeof reviewParts>,
  parts: string[],
  name = local.source.name,
  version = local.source.version,
  update?: Parameters<typeof mergeReview>[1],
) {
  if (!isAgentPluginName(name)) throw new Error('Invalid plugin name');
  const { changes, lineage } = mergeReview(local, update);
  const { fields, skills, source, license } = local;
  const all = parts.length === 1 && parts[0] === 'all';
  if (!all && !parts.includes('order'))
    throw new Error('Choose all or include the required order.');
  const selected = new Map<string, string>();
  function include(skillName: string, reason: string) {
    if (selected.has(skillName)) return;
    const skill = skills.get(skillName);
    if (!skill) throw new Error(`Missing selected Skill: ${skillName}`);
    selected.set(skillName, reason);
    for (const need of skill.requires)
      include(need, `required by ${skillName}`);
  }
  if (all) {
    for (const skill of skills.keys()) include(skill, 'all');
  } else
    for (const part of parts) {
      if (part.startsWith('skill:')) include(part.slice(6), 'selected');
      else if (
        ![
          'order',
          'coordinator',
          'reviewer',
          'view',
          'routine',
          'setup',
        ].includes(part)
      )
        throw new Error(`Unknown review part: ${part}`);
    }
  const keep = (part: string) => all || parts.includes(part);
  const defaults = {
    order: fields.order,
    coordinator: keep('coordinator') ? fields.coordinator : null,
    reviewer: keep('reviewer') ? fields.reviewer : null,
    view: keep('view') ? fields.view : null,
    routine: keep('routine') ? fields.routine : null,
  };
  for (const role of ['coordinator', 'reviewer'] as const) {
    const names = defaults[role];
    if (Array.isArray(names)) for (const skill of names) include(skill, role);
  }
  const setup =
    keep('setup') && fields.setup
      ? Object.fromEntries(
          Object.entries(fields.setup).filter(
            ([key]) => key === 'project' || keep(key),
          ),
        )
      : undefined;
  const included = [...skills.values()].filter((skill) =>
    selected.has(skill.name),
  );
  const review: PluginReviewV1 = {
    version: '1.0',
    id: source.id,
    question: fields.question,
    lineage,
    defaults,
    setup,
    skills: included.map(({ name, requires }) =>
      requires.length ? { name, requires } : { name },
    ),
  };
  for (const part of update?.take ?? []) {
    if (part === 'question' || keep(part)) continue;
    if (part.startsWith('skill:') && selected.has(part.slice(6))) continue;
    throw new Error(`Include the accepted change in --parts: ${part}`);
  }
  const title = all ? fields.title : undefined;
  const manifest: AgentPluginManifestV1 = {
    $schema: AGENT_PLUGIN_MANIFEST_SCHEMA_1_0,
    name,
    version,
    author: { name: source.author },
    license,
    extensions: { [namespace]: { schemaVersion: '1.0', title, review } },
  };
  checkText([name, title, version, source.author, license, review, included]);
  const files = included.map(({ name, text }) => ({
    name,
    text,
    reason: selected.get(name),
  }));
  const copy = { manifest, files };
  const temp = createStationTempDirSync('review-copy');
  try {
    const packageDigest = writeCopy(temp, copy);
    return { packageDigest, ...copy, changes };
  } finally {
    removeStationTempDirSync(temp);
  }
}

// Publish the manifest last. A partial copy cannot be installed. Never
// replace a file, including one created in the destination concurrently.
export function writeCopy(
  directory: string,
  copy: {
    manifest: AgentPluginManifestV1;
    files: Array<{ name: string; text: string }>;
  },
) {
  const options = { flag: 'wx', mode: 0o600 };
  if (copy.files.length) mkdirSync(join(directory, 'skills'), { mode: 0o700 });
  for (const { name, text } of copy.files) {
    const folder = join(directory, 'skills', name);
    mkdirSync(folder, { mode: 0o700 });
    writeFileSync(join(folder, 'SKILL.md'), text, options);
  }
  writeFileSync(
    join(directory, 'plugin.json'),
    `${JSON.stringify(copy.manifest, null, 2)}\n`,
    options,
  );
  return inspectPluginReview(directory).source.packageDigest;
}
