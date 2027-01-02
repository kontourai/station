import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  withLibraryDirectory,
  withLibraryReadDirectory,
} from '../project-library-directory.js';
import {
  ProjectLibraryBusyError,
  ProjectLibraryPermissionError,
  ProjectLibraryUploads,
} from '../project-library-uploads.js';

const makeTempDir = trackTempDirs();

describe.runIf(process.platform === 'win32')('the Library on Windows', () => {
  function native() {
    const koffi = createRequire(import.meta.url)('koffi');
    const kernel = koffi.load('kernel32.dll');
    const open = kernel.func(
      'intptr_t __stdcall CreateFileW(const char16_t *path, uint32_t access, uint32_t share, const void *security, uint32_t disposition, uint32_t flags, intptr_t templateFile)',
    );
    const close = kernel.func('int __stdcall CloseHandle(intptr_t handle)');
    const control = kernel.func(
      'int __stdcall DeviceIoControl(intptr_t handle, uint32_t code, const void *input, uint32_t inputSize, void *output, uint32_t outputSize, _Out_ uint32_t *returned, void *overlapped)',
    );
    return {
      /** Opens a folder as another program does; it shares everything. */
      openFolder(path: string, access: number): number {
        const handle = open(path, access, 7, null, 3, 0x02200000, 0);
        expect(handle).not.toBe(-1);
        return handle;
      },
      close,
      /** Turns an empty folder into a junction where it stands. */
      makeJunction(folder: string, target: string) {
        const handle = this.openFolder(folder, 0x100);
        const real = Buffer.from(`\\??\\${target}`, 'utf16le');
        const data = Buffer.alloc(16 + real.length + 4);
        data.writeUInt32LE(0xa0000003, 0); // IO_REPARSE_TAG_MOUNT_POINT
        data.writeUInt16LE(data.length - 8, 4);
        data.writeUInt16LE(real.length, 10);
        data.writeUInt16LE(real.length + 2, 12);
        real.copy(data, 16);
        const done = control(
          handle,
          0x900a4, // FSCTL_SET_REPARSE_POINT
          data,
          data.length,
          null,
          0,
          [0],
          null,
        );
        close(handle);
        expect(done).not.toBe(0);
      },
    };
  }

  function library() {
    const base = makeTempDir('station-library-windows-');
    const root = join(base, 'library');
    const folder = join(root, 'above', 'folder');
    const outside = join(base, 'outside');
    mkdirSync(folder, { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(folder, 'file.txt'), 'inside');
    writeFileSync(join(outside, 'file.txt'), 'outside');
    const swap = (name: string) => {
      renameSync(name, `${name}-away`);
      symlinkSync(outside, name, 'junction');
    };
    return { root, above: join(root, 'above'), folder, outside, swap };
  }

  /** Windows refuses it because the folder is held, not for another reason. */
  const IN_USE = /E(PERM|BUSY|ACCES)\b/;
  test.each(['folder', 'above', 'root'] as const)(
    'nobody can swap a folder for a link while the Library changes files (%s)',
    async (name) => {
      const at = library();
      await withLibraryDirectory(at.root, at.folder, async (directory) => {
        expect(() => at.swap(at[name])).toThrow(IN_USE);
        const upload = await directory.createUpload();
        expect(() => at.swap(at[name])).toThrow(IN_USE);
        await upload.writeFile(Buffer.from('new'));
        await upload.close();
        await directory.publish(upload.name, 'new.txt');
        await directory.unlink(upload.name);
        expect(() => at.swap(at[name])).toThrow(IN_USE);
        await directory.rename('new.txt', 'moved.txt');
        await directory.unlink('file.txt');
      });
      expect(readdirSync(at.folder)).toEqual(['moved.txt']);
      expect(readFileSync(join(at.outside, 'file.txt'), 'utf8')).toBe(
        'outside',
      );
      expect(readdirSync(at.outside)).toEqual(['file.txt']);
    },
  );

  test('reads and writes only files that really are in the held folder', async () => {
    const at = library();
    await withLibraryReadDirectory(at.root, at.folder, async (directory) => {
      unlinkSync(join(at.folder, 'file.txt'));
      native().makeJunction(at.folder, at.outside);
      await expect(directory.openFile('file.txt')).rejects.toMatchObject({
        code: 'ELOOP',
      });
    });
    const second = library();
    await withLibraryDirectory(
      second.root,
      second.folder,
      async (directory) => {
        unlinkSync(join(second.folder, 'file.txt'));
        native().makeJunction(second.folder, second.outside);
        await expect(directory.createUpload()).rejects.toMatchObject({
          code: 'ELOOP',
        });
      },
    );
    for (const name of readdirSync(second.outside))
      expect(readFileSync(join(second.outside, name), 'utf8')).toBe(
        name === 'file.txt' ? 'outside' : '',
      );
  });

  test('a Project can be deleted while somebody lists its files', async () => {
    const homeDir = makeTempDir('station-library-busy-');
    const root = join(homeDir, 'project-library');
    const uploads = new ProjectLibraryUploads({ homeDir });
    /** Holds the Project's folder as a listing does, until told to end. */
    const list = () => {
      let end = () => {};
      const ended = new Promise<void>((done) => {
        end = done;
      });
      const path = join(root, 'project');
      const listing = withLibraryReadDirectory(root, path, () => ended);
      return { end, listing };
    };
    await uploads.write('project', 'file.txt', Buffer.from('kept'));
    const long = list();
    await expect(
      uploads.removeProject('project', async () => {}),
    ).rejects.toBeInstanceOf(ProjectLibraryBusyError);
    long.end();
    await long.listing;
    expect(readFileSync(join(root, 'project', 'file.txt'), 'utf8')).toBe(
      'kept',
    );
    // A file in it that stays open: Windows doesn't say why it refuses.
    const file = openSync(join(root, 'project', 'file.txt'), 'r');
    await expect(
      uploads.removeProject('project', async () => {}),
    ).rejects.toBeInstanceOf(ProjectLibraryPermissionError);
    closeSync(file);
    expect(readdirSync(join(root, 'project'))).toEqual(['file.txt']);
    const brief = list();
    setTimeout(brief.end, 300);
    await uploads.removeProject('project', async () => {});
    await brief.listing;
    expect(readdirSync(root)).toEqual([]);
  });

  test('waits for another program that has the folder open, and says so when it stays', async () => {
    const at = library();
    const windows = native();
    const read = () =>
      withLibraryReadDirectory(at.root, at.folder, (directory) =>
        directory.entries(),
      );
    const DELETE = 0x10000;
    const brief = windows.openFolder(at.folder, DELETE);
    setTimeout(() => windows.close(brief), 300);
    expect(await read()).toEqual(['file.txt']);
    const staying = windows.openFolder(at.folder, DELETE);
    try {
      await expect(read()).rejects.toMatchObject({
        code: 'EBUSY',
        message: expect.stringContaining(at.folder),
      });
    } finally {
      windows.close(staying);
    }
    expect(await read()).toEqual(['file.txt']);
  });
});
