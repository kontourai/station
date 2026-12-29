/**
 * One import shared by everybody who opens a part, and what became of it. The
 * build's import helper asks for the file again (`scripts/vite-station-parts.mjs`);
 * this only remembers whether it failed before anybody had opened the part, so
 * that opening it starts anew instead of showing an old failure.
 */
export function retryableUiChunk<Module extends object>(
  load: () => Promise<Module>,
  isOpen: () => boolean,
) {
  let attempt: Promise<Module> | undefined;
  let failedWhileClosed: boolean | undefined;
  let hasRetried = false;

  const start = async () => {
    try {
      const module = await load();
      // Loaded: a later reset must not fetch a second copy.
      failedWhileClosed = undefined;
      return module;
    } catch (error) {
      failedWhileClosed = !hasRetried && !isOpen();
      // The next load asks again, so a reconnect can recover this chunk too.
      attempt = undefined;
      throw error;
    }
  };
  return {
    load: () => (attempt ??= start()),
    failedWhileClosed: () => failedWhileClosed === true,
    resetFailure() {
      if (failedWhileClosed !== undefined) {
        hasRetried = true;
        failedWhileClosed = undefined;
      }
    },
  };
}
