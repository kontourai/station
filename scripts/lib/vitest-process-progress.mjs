// Vitest calls onTestModuleQueued from the worker's onCollectStart, before
// imports. The rest of the shard plan may still be waiting for a free fork.
export default class ProcessProgressReporter {
  constructor({ send = (event) => process.send(event) } = {}) {
    this.send = send;
  }

  onTestModuleQueued(file) {
    this.send({ event: 'start', file: file.relativeModuleId });
  }

  onTestModuleEnd(file) {
    this.send({ event: 'end', file: file.relativeModuleId });
  }
}

// The normal stdout and stderr captures are bounded and printed only on
// completion. Keep this separate channel limited to the planned file names.
/** @param {(line: string) => void} [write] */
export function observeProcessFiles(
  child,
  files,
  write = (line) => process.stderr.write(line),
) {
  const pending = new Set(files);
  const active = new Map();
  function receive(message) {
    const file = message?.file;
    if (message?.event === 'start' && pending.delete(file)) {
      const started = performance.now();
      const warning = setTimeout(() => {
        write(
          `[process-heavy] WARNING ${file} still running after 5 minutes\n`,
        );
      }, 300_000);
      warning.unref();
      active.set(file, { started, warning });
      write(`[process-heavy] start ${file}\n`);
    } else if (message?.event === 'end' && active.has(file)) {
      const { started, warning } = active.get(file);
      clearTimeout(warning);
      active.delete(file);
      write(
        `[process-heavy] end ${file} ${Math.ceil(performance.now() - started)}ms\n`,
      );
    }
  }
  child.on('message', receive);
  return () => {
    child.off('message', receive);
    for (const { warning } of active.values()) clearTimeout(warning);
  };
}
