import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  isCanonicalPluginId,
  type PluginUpdateView,
} from '@kontourai/station-contracts/plugin';
import { z } from 'zod';
import {
  GrantsFileStore,
  GrantsStoreUnavailableError,
} from './grants-file-store.js';
import { ReleaseRefusal, release } from './plugin-release-feed.js';

export const policySchema = z
  .object({
    mode: z.enum(['inherit', 'automatic', 'notify', 'pinned']),
    channel: z.enum(['stable', 'preview', 'development']),
    source: z.string().trim().max(2048),
    publicKey: z.string().trim().max(128),
    window: z.enum(['idle', 'overnight']),
    protect: z.boolean(),
    rehearse: z.boolean(),
  })
  .strict();
const enrolled = z
  .object({
    generation: z.string().min(1),
    grantRevision: z.string(),
    policy: policySchema,
    candidate: release.optional(),
    previous: z.string().optional(),
    message: z.string().optional(),
    checked: z.string().datetime().optional(),
    rehearsed: z.string().datetime().optional(),
    retry: z.boolean().optional(),
  })
  .strict();
export type Enrollment = z.infer<typeof enrolled>;
const settings = z
  .object({
    revision: z.string().uuid(),
    defaultMode: z.enum(['automatic', 'notify']),
    entries: z.record(z.string().refine(isCanonicalPluginId), enrolled),
  })
  .strict();
type Settings = z.infer<typeof settings>;

export class UpdatePreferences {
  private store: GrantsFileStore<{ settings?: Settings }>;
  constructor(home: string) {
    this.store = new GrantsFileStore({
      filePath: join(home, 'config', 'plugin-updates.json'),
      emptyValue: {},
      storeLabel: 'plugin update choices',
      shapeProblems: (value) =>
        z.object({ settings }).strict().safeParse(value).success
          ? []
          : ['invalid update settings'],
      makeUnavailableError: (path, detail, cause) =>
        new GrantsStoreUnavailableError(path, detail, { cause }),
    });
  }
  read(): Settings {
    return (
      this.store.read().settings ?? {
        revision: 'initial',
        defaultMode: 'notify',
        entries: {},
      }
    );
  }
  entry(name: string) {
    const { entries } = this.read();
    return Object.hasOwn(entries, name) ? entries[name] : undefined;
  }
  async change(revision: string, edit: (settings: Settings) => void) {
    await this.store.mutate('settings', (current) => {
      const next = current.settings ?? {
        revision: 'initial',
        defaultMode: 'notify',
        entries: {},
      };
      if (next.revision !== revision)
        throw new ReleaseRefusal(
          'Update settings changed. Refresh and try again.',
        );
      edit(next);
      next.revision = randomUUID();
      return { settings: settings.parse(next) };
    });
  }
  /** A decision on a previous install cannot authorize its replacement. */
  token(name: string, generation: string, revision: string) {
    return createHash('sha256')
      .update(JSON.stringify([name, generation, revision]))
      .digest('base64url');
  }
  view(name: string, generation: string, version: string): PluginUpdateView {
    const current = this.read();
    const result = {
      version,
      revision: this.token(name, generation, current.revision),
      defaultMode: current.defaultMode,
    };
    const row = Object.hasOwn(current.entries, name)
      ? current.entries[name]
      : undefined;
    if (!row) return result;
    if (row.generation !== generation)
      return {
        ...result,
        message: 'This installation changed. Review the update settings again.',
      };
    const { candidate, policy, previous, checked, rehearsed, message } = row;
    return {
      ...result,
      candidate,
      policy,
      previous,
      checked,
      rehearsed,
      message,
    };
  }
}
