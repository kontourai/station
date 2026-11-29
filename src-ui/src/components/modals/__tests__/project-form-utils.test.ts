import { describe, expect, test } from 'vitest';
import {
  getWorkingDirectoryLeaf,
  inferProjectNameFromPath,
  inferProjectNameFromRepositoryUrl,
  looksLikeGitUrl,
  looksLikeWorkspacePath,
  normalizeWorkingDirectory,
  repositoryNameFromUrl,
} from '../project-form-utils';

describe('project-form-utils path handling', () => {
  // POSIX behavior is pinned first so the Windows cases below cannot regress
  // it by sharing a code path.
  test('POSIX paths keep their leaf and root forms', () => {
    expect(normalizeWorkingDirectory('/tmp/project/')).toBe('/tmp/project');
    expect(getWorkingDirectoryLeaf('/tmp/project')).toBe('project');
    expect(inferProjectNameFromPath('/tmp/my-project')).toBe('My Project');
    expect(looksLikeWorkspacePath('/tmp/project')).toBe(true);
    expect(looksLikeWorkspacePath('code/')).toBe(false);
  });

  test('Windows paths take their leaf after the last backslash', () => {
    // Splitting on `/` alone treated the whole path as one segment and named
    // the project after it (the pre-fix behavior this pins out).
    expect(getWorkingDirectoryLeaf('C:\\Users\\me\\my-project')).toBe(
      'my-project',
    );
    expect(inferProjectNameFromPath('C:\\Users\\me\\my-project')).toBe(
      'My Project',
    );
    expect(looksLikeWorkspacePath('C:\\Users\\me\\my-project')).toBe(true);
  });

  test('drive roots survive normalization instead of becoming drive-relative', () => {
    // `D:` alone is the process cwd on drive D — stripping the separator
    // from `D:\` would silently point the project somewhere else entirely.
    expect(normalizeWorkingDirectory('D:\\')).toBe('D:\\');
    expect(normalizeWorkingDirectory('D:/')).toBe('D:/');
    expect(getWorkingDirectoryLeaf('D:\\')).toBe('');
    expect(getWorkingDirectoryLeaf('D:/')).toBe('');
    expect(looksLikeWorkspacePath('D:\\')).toBe(false);
    expect(looksLikeWorkspacePath('D:\\projects')).toBe(true);
  });

  test('trailing backslashes are stripped like trailing slashes', () => {
    expect(normalizeWorkingDirectory('C:\\projects\\work\\')).toBe(
      'C:\\projects\\work',
    );
    expect(getWorkingDirectoryLeaf('C:\\projects\\work\\')).toBe('work');
  });
});

describe('clone source handling', () => {
  test.each([
    'https://github.com/acme/notes-api.git',
    'https://github.com/acme/notes-api',
    'https://gitlab.example.com/group/sub/notes-api.git',
    'ssh://git@git.example.com/acme/notes-api.git',
    'ssh://git.example.com:2222/acme/notes-api.git',
    'git@github.com:acme/notes-api.git',
    'github.com:acme/notes-api.git',
    '/srv/mirrors/notes-api.git',
    'C:\\mirrors\\notes-api.git',
    'C:/mirrors/notes-api.git',
    '  https://github.com/acme/notes-api.git  ',
  ])('%j reads as a Git URL', (source) => {
    expect(looksLikeGitUrl(source)).toBe(true);
  });

  test.each([
    '',
    '   ',
    'just words',
    'github.com/acme/notes-api',
    'github.com owner repo',
    'https://github.com',
    'https://github.com/',
    'https://user:secret@github.com/acme/notes-api.git',
    'https://token@github.com/acme/notes-api.git',
    'https://github.com/acme/notes-api.git?ref=main',
    'https://github.com/acme/notes-api.git#readme',
    'ftp://example.com/acme/notes-api.git',
    'http://',
    'https://exa mple.com/acme/notes-api.git',
    'https://github.com/acme/notes\u0000api.git',
    './notes-api.git',
    '~/notes-api.git',
  ])('%j does not read as a Git URL', (source) => {
    expect(looksLikeGitUrl(source)).toBe(false);
  });

  test('the repository name is the last segment without .git', () => {
    expect(repositoryNameFromUrl('https://github.com/acme/notes-api.git')).toBe(
      'notes-api',
    );
    expect(repositoryNameFromUrl('git@github.com:acme/notes-api.git')).toBe(
      'notes-api',
    );
    expect(repositoryNameFromUrl('C:\\mirrors\\notes-api.git')).toBe(
      'notes-api',
    );
    expect(repositoryNameFromUrl('https://github.com/acme/notes-api/')).toBe(
      'notes-api',
    );
    expect(repositoryNameFromUrl('')).toBe('');
  });

  test('the suggested project name is spelled like a folder name', () => {
    expect(
      inferProjectNameFromRepositoryUrl(
        'https://github.com/acme/notes-api.git',
      ),
    ).toBe('Notes API');
    expect(inferProjectNameFromRepositoryUrl('')).toBe('');
  });
});

describe('names taken from a folder or a repository', () => {
  test.each([
    ['/code/notes-api', 'Notes API'],
    ['/code/billing_api', 'Billing API'],
    ['/code/NotesAPI', 'NotesAPI'],
    ['/code/marketing-site', 'Marketing Site'],
    ['/code/web-ui-kit', 'Web UI Kit'],
    ['/code/aws-sdk-cli', 'AWS SDK CLI'],
    ['/code/my-iPhone-app', 'My iPhone App'],
    ['/code/rapid-fire', 'Rapid Fire'],
  ])('%s is named %s', (path, name) => {
    expect(inferProjectNameFromPath(path)).toBe(name);
  });

  test('a repository is named the same way as a folder', () => {
    expect(
      inferProjectNameFromRepositoryUrl('git@github.com:acme/billing_api.git'),
    ).toBe('Billing API');
  });
});
