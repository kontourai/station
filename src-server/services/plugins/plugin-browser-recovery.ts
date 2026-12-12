import {
  existsSync,
  lstatSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isCanonicalPluginId } from '@kontourai/station-contracts/plugin';
import { assertRequiredSlotDefaultMutable } from '@kontourai/station-contracts/required-slots';

export class PluginBrowserRecoveryValidationError extends Error {}

/** Browser admission is separate from the installed package and its grants. */
export class PluginBrowserRecovery {
  private readonly disabledDirectory: string;

  constructor(
    home: string,
    private bootRequested: boolean,
  ) {
    this.disabledDirectory = join(home, 'config', 'disabled-plugin-bundles');
  }

  isBootRequested(): boolean {
    return this.bootRequested;
  }

  leaveBootSafeMode(): void {
    this.bootRequested = false;
  }

  isDisabled(name: string): boolean {
    if (!isCanonicalPluginId(name)) return false;
    try {
      lstatSync(join(this.disabledDirectory, `plugin-${name}`));
      return true;
    } catch (error) {
      return !(
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      );
    }
  }

  setEnabled(name: string, enabled: boolean): void {
    try {
      if (!enabled) assertRequiredSlotDefaultMutable(name, 'disable');
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new PluginBrowserRecoveryValidationError(error.message);
    }
    if (!isCanonicalPluginId(name))
      throw new PluginBrowserRecoveryValidationError('Invalid plugin identity');
    const marker = join(this.disabledDirectory, `plugin-${name}`);
    if (enabled) {
      rmSync(marker, { force: true });
      return;
    }
    mkdirSync(this.disabledDirectory, { recursive: true, mode: 0o700 });
    if (!existsSync(marker))
      writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  }
}
