import {
  copyFileSync,
  linkSync,
  mkdirSync,
  promises as nativeFs,
  realpathSync,
  renameSync,
  symlinkSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  verifyWindowsFileRead,
  verifyWindowsPrivateTree,
} from '@kontourai/station-shared/windows-file-security';
import {
  encodePowerShellCommand,
  runWindowsTrustCommand,
  WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
  windowsSystemUtilityPath,
} from '@kontourai/station-shared/windows-path-trust';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  captureHostImages,
  defaultSharedTempDirs,
  hostImageCaptureRoots,
} from '../host-image-capture.js';
import { HostImageTurnCapture } from '../host-image-turn-capture.js';

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof fsPromises>()),
}));

const temporary = trackTempDirs();
const windows = test.runIf(process.platform === 'win32');
const rootsFor = (cwd: string, worktrees: string[] = []) =>
  hostImageCaptureRoots({ cwd, listWorktrees: async () => worktrees });

windows(
  'Windows keeps a picture from its owner in a shared project folder',
  async () => {
    const base = realpathSync(temporary('station-image-acl-'));
    const cwd = join(base, 'pictures');
    verifyWindowsPrivateTree(cwd, true);
    const path = join(cwd, 'image.png');
    copyFileSync(
      join(import.meta.dirname, 'fixtures', 'host-images', 'chromium.png'),
      path,
    );
    const roots = await rootsFor(cwd);
    expect(roots).toEqual([cwd]);
    expect(await rootsFor(`${cwd}/`)).toEqual([cwd]);
    expect(await rootsFor(`${base}//pictures`)).toEqual([cwd]);
    expect(await rootsFor(`${cwd}/../pictures`)).toEqual([]);
    expect(
      (await captureHostImages({ paths: [path], roots })).attachments,
    ).toHaveLength(1);

    const command = encodePowerShellCommand(`
    $ErrorActionPreference = 'Stop'
    $folder = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(cwd).toString('base64')}'))
    $acl = [IO.Directory]::GetAccessControl($folder)
    $everyone = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($everyone,'Write','Allow'))
    [IO.Directory]::SetAccessControl($folder,$acl)
  `);
    const result = runWindowsTrustCommand(
      windowsSystemUtilityPath('powershell'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', command],
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(await rootsFor(cwd)).toEqual([cwd]);
    expect(await rootsFor(base, [cwd])).toEqual([base, cwd]);
    expect(
      (await captureHostImages({ paths: [path], roots })).attachments,
    ).toHaveLength(1);
    linkSync(path, join(cwd, 'other.png'));
    const capture = await captureHostImages({ paths: [path], roots });
    expect(capture.sources).toEqual([{ path, refused: 'hard-linked' }]);
    expect(capture.attachments).toEqual([]);
  },
  WINDOWS_TRUST_COMMAND_TIMEOUT_MS + 5000,
);

windows(
  'Windows checks drive roots, public folders and temporary folders',
  async () => {
    const systemTemp = join(process.env.SystemRoot ?? 'C:\\Windows', 'Temp');
    const shared = await defaultSharedTempDirs();
    expect(shared).toContain(realpathSync(tmpdir()));
    expect(shared.map((path) => path.toLowerCase())).toContain(
      systemTemp.toLowerCase(),
    );
    expect(await rootsFor(tmpdir())).toEqual([]);
    expect(await rootsFor(systemTemp)).toEqual([]);
    for (const folder of [
      'D:\\',
      process.env.PUBLIC ?? 'C:\\Users\\Public',
      '\\\\?\\C:\\dev',
      '\\\\.\\C:\\dev',
      '\\\\host\\share',
    ]) {
      expect(await rootsFor(folder)).toEqual([]);
    }
  },
);

const makeProject = trackTempDirs({ base: process.env.ProgramData });

windows(
  'Windows accepts a project under ProgramData and leaves out ProgramData itself',
  async ({ onTestFinished }) => {
    const project = realpathSync(makeProject('station-image-project-'));
    onTestFinished(async () => {
      await expect(nativeFs.lstat(project)).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });
    const programData = realpathSync(join(project, '..'));
    expect(programData).toBe(realpathSync(process.env.ProgramData!));
    const path = join(project, 'image.png');
    copyFileSync(
      join(import.meta.dirname, 'fixtures', 'host-images', 'chromium.png'),
      path,
    );
    const roots = await rootsFor(project);
    expect(roots).toEqual([project]);
    expect(
      (await captureHostImages({ paths: [path], roots })).attachments,
    ).toHaveLength(1);
    expect(await rootsFor(programData)).toEqual([]);
  },
);

windows(
  'Windows distinguishes picture file IDs above the safe integer limit',
  async () => {
    const folder = realpathSync(temporary('station-image-file-id-'));
    const path = join(folder, 'image.png');
    copyFileSync(
      join(import.meta.dirname, 'fixtures', 'host-images', 'chromium.png'),
      path,
    );
    const first = 2n ** 53n;
    const second = first + 1n;
    expect(Number(first)).toBe(Number(second));
    let identity = first;
    const lstat = vi
      .spyOn(fsPromises, 'lstat')
      .mockImplementation(async (file, options) => {
        const stat = await nativeFs.lstat(file, options);
        if (file === path)
          stat.ino = options?.bigint ? identity : Number(identity);
        return stat;
      });
    const open = vi
      .spyOn(fsPromises, 'open')
      .mockImplementation(async (...args) => {
        const handle = await nativeFs.open(...args);
        const stat = handle.stat.bind(handle);
        vi.spyOn(handle, 'stat').mockImplementation(async (options) => {
          const result = await stat(options);
          result.ino = options?.bigint ? first : Number(first);
          return result;
        });
        return handle;
      });
    try {
      const capture = (afterOpen = identity) =>
        captureHostImages({
          paths: [path],
          roots: [folder],
          hooks: {
            beforeOpen: () => {
              identity = afterOpen;
            },
          },
        });
      expect((await capture()).attachments).toHaveLength(1);
      const refused = [{ path, refused: 'unreadable' }];
      expect((await capture(second)).sources).toEqual(refused);
      expect((await capture(first)).sources).toEqual(refused);
    } finally {
      open.mockRestore();
      lstat.mockRestore();
    }
  },
);

windows(
  'Windows rechecks a project folder when it becomes a junction',
  async () => {
    const base = realpathSync(temporary('station-image-junction-'));
    const folder = join(base, 'project');
    mkdirSync(folder);
    const roots = await rootsFor(folder);
    expect(roots).toEqual([folder]);
    const pictures = join(base, 'Pictures');
    mkdirSync(pictures);
    copyFileSync(
      join(import.meta.dirname, 'fixtures', 'host-images', 'chromium.png'),
      join(pictures, 'photo.png'),
    );
    renameSync(folder, join(base, 'original'));
    symlinkSync(pictures, folder, 'junction');
    expect(await rootsFor(folder)).toEqual([]);
    const result = await captureHostImages({
      paths: [join(folder, 'photo.png')],
      roots,
    });
    expect(result.attachments).toEqual([]);
    expect(result.sources[0]?.refused).toBe('windows-folder');
    const warn = vi.fn();
    const publish = vi.fn();
    const capture = new HostImageTurnCapture({
      enabled: () => true,
      eventStore: {
        listTurnEventsByMethods: () => [],
        resolveEventContent: () => [],
      },
      sessionCwd: () => folder,
      publish,
      logger: { warn },
    });
    expect(await capture.instructionFor('windows-images')).toBeUndefined();
    const path = join(folder, 'photo.png').replaceAll('\\', '/');
    capture.observe({
      eventId: 'done',
      method: 'turn.completed',
      threadId: 'windows-images',
      turnId: 'image-turn',
      createdAt: new Date().toISOString(),
      provider: 'codex',
      outputText: `![photo](<${path}>)`,
    });
    await capture.settled();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'content.host-images',
        sources: [{ path, refused: 'windows-folder' }],
      }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Windows could not verify'),
      expect.objectContaining({ directory: folder }),
    );
  },
);

windows(
  'Windows rechecks the picture when a junction replaces the project during capture',
  async () => {
    const base = realpathSync(temporary('station-image-open-folder-'));
    const project = join(base, 'projects');
    const pictures = join(base, 'Pictures');
    const original = join(base, 'original');
    const path = join(project, 'photo.png');
    const second = join(pictures, 'photo.png');
    const fixtures = join(import.meta.dirname, 'fixtures', 'host-images');
    mkdirSync(project);
    mkdirSync(pictures);
    copyFileSync(join(fixtures, 'chromium.png'), path);
    copyFileSync(join(fixtures, 'sips-exif.png'), second);
    const roots = await rootsFor(project);
    const replace = () => {
      renameSync(project, original);
      symlinkSync(pictures, project, 'junction');
    };
    const beforeOpen = vi.fn(replace);
    const result = await captureHostImages({
      paths: [path],
      roots,
      hooks: { beforeOpen },
    });
    expect(beforeOpen).toHaveBeenCalledOnce();
    expect(result.sources).toEqual([{ path, refused: 'unreadable' }]);
    expect(result.attachments).toEqual([]);
    // Some Windows versions hold the folder in place until capture finishes.
    const attempt = beforeOpen.mock.results[0];
    if (attempt.type === 'throw') {
      expect(attempt.value).toMatchObject({
        code: expect.stringMatching(/^(EBUSY|EPERM|EACCES)$/),
      });
      replace();
    }
    expect(realpathSync(path)).toBe(second);
    const file = await fsPromises.open(path, 'r');
    try {
      expect(verifyWindowsFileRead(file.fd, second, true)).toBe('verified');
      expect(() => verifyWindowsFileRead(file.fd, path, true)).toThrow(
        'Windows could not confirm the local file path',
      );
    } finally {
      await file.close();
    }
  },
);

windows(
  'Windows checks the picture owner in a project and keeps the recorded session folder',
  async (context) => {
    const base = realpathSync(temporary('station-image-owner-'));
    const cwd = join(base, 'project');
    const sessionTmpDir = join(base, 'session');
    const paths = [cwd, sessionTmpDir].map((folder) => {
      mkdirSync(folder);
      const path = join(folder, 'image.png');
      copyFileSync(
        join(import.meta.dirname, 'fixtures', 'host-images', 'chromium.png'),
        path,
      );
      return path;
    });
    const command = encodePowerShellCommand(`
    $ErrorActionPreference = 'Stop'
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 77 }
    $paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(JSON.stringify(paths)).toString('base64')}')) | ConvertFrom-Json
    foreach ($file in $paths) {
      & "$env:SystemRoot\\System32\\icacls.exe" $file /setowner '*S-1-5-18'
      if ($LASTEXITCODE -ne 0) { throw 'Test picture owner could not be set' }
      if ([IO.File]::GetAccessControl($file).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne 'S-1-5-18') { throw 'Test owner was not confirmed' }
    }
  `);
    const result = runWindowsTrustCommand(
      windowsSystemUtilityPath('powershell'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', command],
    );
    expect(result.error).toBeUndefined();
    if (result.status === 77)
      context.skip('Changing a test picture owner requires an administrator');
    expect(result.status, result.stderr).toBe(0);
    const roots = await hostImageCaptureRoots({
      cwd,
      sessionTmpDir,
      listWorktrees: async () => [],
    });
    const alias = join(sessionTmpDir, 'alias');
    symlinkSync(cwd, alias, 'junction');
    paths.push(join(alias, 'image.png'));
    const capture = await captureHostImages({ paths, roots, sessionTmpDir });
    expect(capture.attachments).toHaveLength(1);
    expect(capture.sources).toEqual([
      { path: paths[0], refused: 'other-owner' },
      { path: paths[1], attachmentIndex: 0 },
      { path: paths[2], refused: 'unreadable' },
    ]);
  },
  WINDOWS_TRUST_COMMAND_TIMEOUT_MS + 5000,
);

windows(
  'Windows pauses picture opens while one is overdue and resumes after it settles',
  async () => {
    const folder = realpathSync(temporary('station-image-open-'));
    const path = join(folder, 'image.png');
    copyFileSync(
      join(import.meta.dirname, 'fixtures', 'host-images', 'chromium.png'),
      path,
    );
    const capture = () => captureHostImages({ paths: [path], roots: [folder] });
    let release!: () => void;
    const pending = new Promise<never>((_, reject) => {
      release = () => reject(new Error('Open cancelled'));
    });
    const open = vi.spyOn(fsPromises, 'open').mockReturnValueOnce(pending);
    vi.useFakeTimers();
    try {
      const first = capture();
      await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(5000);
      expect((await first).sources).toEqual([{ path, refused: 'unreadable' }]);
      expect((await capture()).sources).toEqual([
        { path, refused: 'unreadable' },
      ]);
      expect(open).toHaveBeenCalledOnce();
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect((await capture()).attachments).toHaveLength(1);
      expect(open).toHaveBeenCalledTimes(2);
    } finally {
      release();
      vi.useRealTimers();
      open.mockRestore();
    }
  },
);
