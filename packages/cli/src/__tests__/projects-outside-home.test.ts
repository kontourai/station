import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  describeProjectsOutsideHome,
  projectsOutsideHome,
} from '../commands/projects-outside-home.js';

const makeTempDir = trackTempDirs();

function person() {
  const user = realpathSync(makeTempDir('backup-outside-'));
  const home = join(user, '.station');
  const project = (slug: string, value: unknown) => {
    mkdirSync(join(home, 'projects', slug), { recursive: true });
    writeFileSync(
      join(home, 'projects', slug, 'project.json'),
      typeof value === 'string' ? value : JSON.stringify(value),
    );
  };
  return { user, home, project };
}

it('names the Projects whose files no backup of the home holds, made by Station or chosen', () => {
  const { user, home, project } = person();
  mkdirSync(join(home, 'workspaces', 'old'), { recursive: true });
  project('harbor-map', {
    name: 'Harbor map',
    workingDirectory: join(user, 'Station', 'harbor-map'),
  });
  project('notes', { name: 'Notes', workingDirectory: '~/work/notes' });
  // In the home, so in the backup: an earlier Station's folder.
  project('old', {
    name: 'Old',
    workingDirectory: join(home, 'workspaces', 'old'),
  });
  project('no-folder', { name: 'No folder' });
  project('broken', '{');
  const outside = projectsOutsideHome(home, user);
  expect(outside).toEqual([
    { name: 'Harbor map', folder: join('~', 'Station', 'harbor-map') },
    { name: 'Notes', folder: join('~', 'work', 'notes') },
  ]);
  expect(describeProjectsOutsideHome(outside)).toBe(
    `2 Projects keep their files outside Station, for example ${join('~', 'Station', 'harbor-map')}. They aren't in this backup. Back up those folders as well.`,
  );
  expect(describeProjectsOutsideHome(outside.slice(0, 1))).toBe(
    `The Project Harbor map keeps its files outside Station, in ${join('~', 'Station', 'harbor-map')}. They aren't in this backup. Back up that folder as well.`,
  );
});

it('says nothing without such a Project, and looks at the real place behind a link', () => {
  const { user, home, project } = person();
  expect(projectsOutsideHome(home, user)).toEqual([]);
  expect(describeProjectsOutsideHome([])).toBeUndefined();
  mkdirSync(join(user, 'Station', 'moved'), { recursive: true });
  mkdirSync(join(home, 'workspaces'), { recursive: true });
  symlinkSync(
    join(user, 'Station', 'moved'),
    join(home, 'workspaces', 'moved'),
    'junction',
  );
  project('moved', {
    name: 'Moved',
    workingDirectory: join(home, 'workspaces', 'moved'),
  });
  expect(projectsOutsideHome(home, user)).toHaveLength(1);
});
