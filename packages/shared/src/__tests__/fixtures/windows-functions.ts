import { createRequire } from 'node:module';

export type WindowsFunction = (...args: unknown[]) => unknown;
type Koffi = {
  load: (name: string | null) => {
    func: (signature: string) => WindowsFunction;
  };
};
const koffiOf = () => createRequire(import.meta.url)('koffi') as Koffi;

/**
 * Puts something between Station and single functions of Windows, by name; all
 * others stay Windows' own. Before Station's first call: it loads them once.
 */
export function standBetweenWindows(
  between: Record<string, (real: WindowsFunction) => WindowsFunction>,
): void {
  const koffi = koffiOf();
  const { load } = koffi;
  koffi.load = (name) => {
    const library = load(name);
    return {
      func: (signature) => {
        const real = library.func(signature);
        const called = / (\w+)\(/.exec(signature)?.[1] ?? '';
        return between[called]?.(real) ?? real;
      },
    };
  };
}

/** Opens a file as a program that lets nobody else in; answers how to let go. */
export function lockWindowsFile(path: string): () => void {
  const kernel = koffiOf().load('kernel32.dll');
  const handle = kernel.func(
    'intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t creation, uint32_t flags, intptr_t template)',
  )(path, 0xc0000000, 0, null, 3, 0, 0);
  if (handle === -1) throw new Error(`Windows did not open ${path}`);
  return () => {
    kernel.func('int __stdcall CloseHandle(intptr_t handle)')(handle);
  };
}
