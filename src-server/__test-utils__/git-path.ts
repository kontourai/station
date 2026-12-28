/** A path as Git writes it in what it lists, also on Windows. */
export const gitPath = (path: string): string =>
  process.platform === 'win32' ? path.replaceAll('\\', '/') : path;
