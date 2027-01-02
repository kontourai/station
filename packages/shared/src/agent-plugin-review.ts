import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type AgentPluginManifestV1,
  STATION_AGENT_PLUGIN_EXTENSION_ID as namespace,
  type PluginReviewV1,
  type ReviewBindingV1,
  type ReviewDefaultsV1,
} from '@kontourai/station-contracts/agent-plugin';
import {
  frontmatterToProperties,
  parseFrontmatter,
  validateSkillContent,
} from 'agent-skills-ts-sdk';
import { z } from 'zod';
import { parseAgentPluginManifest } from './agent-plugin-manifest.js';
import { validateStationExtension } from './agent-plugin-validators.generated.mjs';
import {
  computePluginTreeDigest,
  manifestOnlyPluginDigest,
} from './plugin-tree-digest.js';
import { readBoundedRegularBytesSync } from './regular-file.js';

const reference = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const bindingSchema = z.strictObject({
  version: z.literal('1.0'),
  packageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  project: reference,
  agents: z.strictObject({
    coordinator: reference.optional(),
    reviewer: reference.optional(),
  }),
  // Validate the merged defaults once, with the same schema as plugin.json.
  overrides: z.partialRecord(
    z.enum(['order', 'coordinator', 'reviewer', 'view', 'routine']),
    z.unknown(),
  ),
});

function read(root: string, path: string) {
  const bytes = readBoundedRegularBytesSync(join(root, path), 64 * 1024);
  if (bytes === null)
    throw new Error(
      `Missing or invalid review contribution ${path} (expected regular file up to 64 KiB)`,
    );
  return bytes;
}

// A no-code review has a closed file set. In particular never follow a Skill
// directory link, read MCP configuration or discover a build script.
function checkDirectory(
  root: string,
  path: string,
  directories: string[],
  files: string[],
) {
  const missing = new Set([...directories, ...files]);
  for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
    missing.delete(entry.name);
    if (!path && entry.name === '.git') continue;
    if (entry.isDirectory() && directories.includes(entry.name)) continue;
    if (entry.isFile() && files.includes(entry.name)) continue;
    throw new Error(
      `Unsupported file in no-code review: ${join(path, entry.name)}`,
    );
  }
  if (missing.size)
    throw new Error(
      `Missing required review contribution: ${join(path, [...missing][0])}`,
    );
}

function readSkills(root: string, review: PluginReviewV1) {
  const names = review.skills.map((skill) => skill.name);
  if (new Set(names).size !== names.length)
    throw new Error('Duplicate review Skill name');
  checkDirectory(root, '', names.length ? ['skills'] : [], ['plugin.json']);
  if (names.length) checkDirectory(root, 'skills', names, []);
  return review.skills.map(({ name }) => {
    const path = `skills/${name}/SKILL.md`;
    checkDirectory(root, `skills/${name}`, [], ['SKILL.md']);
    const text = read(root, path).toString('utf8');
    const errors = validateSkillContent(text);
    if (errors.length) throw new Error(`${path}: ${errors.join('; ')}`);
    if (frontmatterToProperties(parseFrontmatter(text).metadata).name !== name)
      throw new Error(`${path}: Skill name must be ${name}`);
    return { name, text };
  });
}

const roles = ['coordinator', 'reviewer'] as const;

function validateReferences(
  review: PluginReviewV1,
  defaults: ReviewDefaultsV1,
) {
  const dependencies = new Map(
    review.skills.map((skill) => [skill.name, skill.requires ?? []]),
  );
  const checked = new Set<string>();
  function visit(name: string, path: string[]) {
    if (checked.has(name)) return;
    const needs = dependencies.get(name);
    const chain = [...path, name];
    if (!needs)
      throw new Error(`Missing required Skill: ${chain.join(' -> ')}`);
    if (path.includes(name))
      throw new Error(`Review Skill cycle: ${chain.join(' -> ')}`);
    for (const need of needs) visit(need, chain);
    checked.add(name);
  }
  for (const name of dependencies.keys()) visit(name, []);
  for (const role of roles) {
    const selection = defaults[role];
    if (!Array.isArray(selection)) continue;
    for (const name of selection) {
      visit(name, [role]);
      for (const need of dependencies.get(name) ?? [])
        if (!selection.includes(need))
          throw new Error(
            `${role}: ${name} requires explicit selection of ${need}`,
          );
    }
  }
}

function bind(review: PluginReviewV1, packageDigest: string, input: unknown) {
  const parsed = bindingSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid review ${issue.path.join('.') || 'binding'}: ${issue.message}`,
    );
  }
  const data = parsed.data;
  if (data.packageDigest !== packageDigest)
    throw new Error(
      'Review source changed. Inspect the package and explicitly rebind its digest.',
    );
  const defaults = {
    ...review.defaults,
    ...data.overrides,
  } as ReviewDefaultsV1;
  if (
    !validateStationExtension({
      schemaVersion: '1.0',
      review: { ...review, defaults },
    })
  ) {
    const error = validateStationExtension.errors?.[0];
    throw new Error(
      `Invalid review override ${error?.instancePath}: ${error?.message}`,
    );
  }
  validateReferences(review, defaults);
  for (const role of roles) {
    if (defaults[role] !== null && !data.agents[role])
      throw new Error(`Unresolved local Agent for ${role}`);
    if (defaults[role] === null && data.agents[role])
      throw new Error(`Remove the unused local Agent for ${role}`);
  }
  return data as ReviewBindingV1;
}

/** Local inspection only. No plugin import, install, Agent selection write or host request. */
export function inspectPluginReview(directory: string, local?: unknown) {
  const root = realpathSync(directory);
  const bytes = read(root, 'plugin.json');
  const candidate: unknown = JSON.parse(bytes.toString('utf8'));
  const parsed = parseAgentPluginManifest(candidate, (report) => {
    throw new Error(report.message);
  });
  const extension = parsed?.stationExtension;
  const review = extension?.review;
  if (!review || !extension || !parsed)
    throw new Error('Expected a Station review in plugin.json');
  const { name, version, author } = parsed.manifest;
  if (!version?.trim() || !author?.name?.trim())
    throw new Error('Review requires plugin version and author.name');
  const manifest = candidate as AgentPluginManifestV1;
  if (Object.keys(manifest.extensions ?? {}).some((key) => key !== namespace))
    throw new Error(
      'No-code review accepts only the Station title and review. Inspect executable contributions separately.',
    );
  validateReferences(review, review.defaults);
  const skills = readSkills(root, review);
  const packageDigest = skills.length
    ? computePluginTreeDigest(root)
    : manifestOnlyPluginDigest(bytes);
  if (!packageDigest) throw new Error('Unable to identify review package');
  const binding =
    local === undefined ? undefined : bind(review, packageDigest, local);
  const effective = { ...review.defaults, ...binding?.overrides };
  const changes = (
    Object.keys(review.defaults) as Array<keyof ReviewDefaultsV1>
  )
    .filter((key) => !isDeepStrictEqual(review.defaults[key], effective[key]))
    .map((key) => ({
      key,
      before: review.defaults[key],
      after: effective[key],
    }));
  return {
    source: {
      author: author.name,
      name,
      version,
      id: review.id,
      packageDigest,
    },
    manifest,
    skills,
    binding,
    effective,
    changes,
  };
}

/** Rebuild the portable Skill without local metadata or tool preferences. */
export function portableReviewSkill(text: string): string {
  const { metadata, body } = parseFrontmatter(text);
  const lines = ['---'];
  for (const key of [
    'name',
    'description',
    'license',
    'compatibility',
  ] as const) {
    const value = metadata[key];
    if (value !== undefined) lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  return [...lines, '---', '', body.trim(), ''].join('\n');
}
