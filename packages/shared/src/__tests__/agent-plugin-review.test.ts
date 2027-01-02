import {
  cpSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { inspectPluginReview } from '../agent-plugin-review.js';
import { buildPlugin } from '../build.js';
import { computePluginTreeDigest } from '../plugin-tree-digest.js';

const makeTempDir = trackTempDirs();
const example = resolve('examples/unblock-review/package');
const binding = JSON.parse(
  readFileSync('examples/unblock-review/bindings/release.json', 'utf8'),
);

function copy() {
  const directory = makeTempDir('station-plugin-review-');
  cpSync(example, directory, { recursive: true });
  const file = join(directory, 'plugin.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const extension = manifest.extensions['io.kontourai.station'];
  return {
    directory,
    extension,
    review: extension.review,
    save: () => writeFileSync(file, JSON.stringify(manifest)),
  };
}

describe('no-code review author validation', () => {
  test('the author build verifies the named Markdown files without building a bundle', async () => {
    const { directory } = copy();
    await expect(buildPlugin(directory)).resolves.toEqual({ built: false });
    const file = join(directory, 'skills/coordinate/SKILL.md');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('name: coordinate', 'name: another'),
    );
    await expect(buildPlugin(directory)).rejects.toThrow(
      /coordinate.*Skill name/,
    );
    rmSync(file);
    await expect(buildPlugin(directory)).rejects.toThrow(/Missing.*coordinate/);
  });

  test('a rule-only package builds with no Skills, roles, view or routine', async () => {
    const { directory, review, save } = copy();
    review.skills = [];
    review.defaults = {
      order: 'oldest-first',
      coordinator: null,
      reviewer: null,
      view: null,
      routine: null,
    };
    delete review.setup;
    rmSync(join(directory, 'skills'), { recursive: true });
    save();
    expect(inspectPluginReview(directory)).toMatchObject({
      skills: [],
      source: { packageDigest: computePluginTreeDigest(directory) },
      effective: review.defaults,
    });
    await expect(buildPlugin(directory)).resolves.toEqual({ built: false });
  });

  test('same author, name and version cannot redirect an existing Skill selection', () => {
    const { directory } = copy();
    expect(inspectPluginReview(directory, binding).source.packageDigest).toBe(
      binding.packageDigest,
    );
    writeFileSync(
      join(directory, 'skills/release-review/SKILL.md'),
      '\nChanged.\n',
      { flag: 'a' },
    );
    expect(() => inspectPluginReview(directory, binding)).toThrow(
      /source changed/,
    );
  });

  test('refuses missing, cyclic and implicit Skill dependencies with the relevant edges', () => {
    const { directory, review, save } = copy();
    review.skills[0].requires = ['absent'];
    save();
    expect(() => inspectPluginReview(directory)).toThrow(
      'coordinate -> absent',
    );
    review.skills[0].requires = ['release-review'];
    save();
    expect(() => inspectPluginReview(directory)).toThrow(
      /coordinate requires explicit selection of release-review/,
    );
    review.skills[1].requires = ['coordinate'];
    save();
    expect(() => inspectPluginReview(directory)).toThrow(
      'coordinate -> release-review -> coordinate',
    );
  });

  test.each(['build', 'entrypoint', 'serverModule'])(
    'refuses %s in the no-code author build',
    async (key) => {
      const { directory, extension, save } = copy();
      extension[key] = './run.js';
      save();
      await expect(buildPlugin(directory)).rejects.toThrow(
        /Invalid Station extension/,
      );
    },
  );

  test.each(['mcp.json', 'skills/coordinate/run.sh', 'package.json'])(
    'refuses additional payload %s',
    (name) => {
      const { directory } = copy();
      writeFileSync(join(directory, name), '{}');
      expect(() => inspectPluginReview(directory)).toThrow(/Unsupported file/);
    },
  );

  test('refuses a linked Skill directory even if its target is valid', () => {
    const { directory } = copy();
    const path = join(directory, 'skills/coordinate');
    rmSync(path, { recursive: true });
    symlinkSync(join(example, 'skills/coordinate'), path, 'junction');
    expect(() => inspectPluginReview(directory)).toThrow(/Unsupported file/);
  });

  test.each([
    { order: 'script' },
    { reviewer: ['unknown'] },
    { routine: '* * * * *' },
    { reviewer: ['release-review', 'release-review'] },
    {
      view: { version: '1.0', descriptorId: 'pane:builtin:chat', script: 'go' },
    },
    { project: 'leak' },
  ])('refuses invalid overrides %j', (overrides) => {
    expect(() =>
      inspectPluginReview(example, { ...binding, overrides }),
    ).toThrow(/Invalid review override|Missing required Skill/);
  });

  test('distinct recipient choices preserve the source and never add a Skill implicitly', () => {
    for (const reviewer of ['inherit', [], ['evidence-review']]) {
      const result = inspectPluginReview(example, {
        ...binding,
        overrides: { reviewer },
      });
      expect(result.changes).toEqual([
        { key: 'reviewer', before: ['release-review'], after: reviewer },
      ]);
    }
    const rule = inspectPluginReview(example, {
      ...binding,
      agents: {},
      overrides: {
        coordinator: null,
        reviewer: null,
        view: null,
        routine: null,
      },
    });
    expect(rule.effective).toEqual({
      order: 'downstream-impact',
      coordinator: null,
      reviewer: null,
      view: null,
      routine: null,
    });
    expect(() =>
      inspectPluginReview(example, { ...binding, agents: {} }),
    ).toThrow(/Unresolved local Agent for coordinator/);
    expect(() =>
      inspectPluginReview(example, { ...binding, grants: [] }),
    ).toThrow(/grants/);
  });
});
