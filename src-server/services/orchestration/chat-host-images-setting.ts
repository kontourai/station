import type { AppConfig } from '@kontourai/station-contracts/config';
import type { Logger } from '../../utils/logger.js';

/**
 * **Chat images from the host** (`AppConfig.chatHostImages`), the ordinary
 * Station setting that replaced the `chat-host-images` Feature Preview.
 *
 * It is the only preview that graduated while it was on by default, and some
 * operators had turned it off. So an absent key reads as the home's saved
 * preview choice: saved off stays off, and no saved choice means on. Startup
 * writes a saved off choice into the key once ({@link migrateSavedPreviewChoice}),
 * so Settings shows it, and then removes the saved preview entry, so clearing
 * the setting later (Restore Station defaults) means on rather than the old
 * choice again. The read-time fallback keeps the choice until that is done.
 * Other retired previews keep their saved entries because a build may bind
 * them conditionally; this one is no longer bound anywhere.
 *
 * Read synchronously at each consuming branch: the engine-start TMPDIR policy
 * (`session-tmpdir.ts`), the first-turn instruction and each settled turn's
 * capture (`host-image-turn-capture.ts`), and the compatibility catalog entry
 * older clients read. A setting or saved choice that cannot be read selects
 * off, as the preview's unreadable state did.
 */
export interface ChatHostImagesSettingDeps {
  /** The effective app config, read synchronously. Throws when unreadable. */
  readAppConfig: () => AppConfig;
  /** The home's saved `chat-host-images` preview choice. Throws when unreadable. */
  savedPreviewChoice: () => boolean | undefined;
  /** Removes that saved choice once the setting holds it. */
  forgetSavedPreviewChoice: () => Promise<void>;
  mutateAppConfig: (
    mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
  ) => Promise<unknown>;
  logger: Pick<Logger, 'info' | 'warn'>;
}

export type ChatHostImagesMigration =
  | 'migrated-off'
  | 'nothing-to-migrate'
  | 'saved-on-removed'
  | 'already-set'
  | 'saved-choice-unreadable';

export class ChatHostImagesSetting {
  private reportedUnreadable = false;

  constructor(private readonly deps: ChatHostImagesSettingDeps) {}

  /** Whether Station copies host images and gives engines a session TMPDIR now. */
  enabled(): boolean {
    let stored: unknown;
    try {
      stored = this.deps.readAppConfig().chatHostImages;
    } catch (error) {
      return this.unreadable('app configuration', error);
    }
    if (typeof stored === 'boolean') return stored;
    try {
      return this.deps.savedPreviewChoice() ?? true;
    } catch (error) {
      return this.unreadable('saved Feature Preview choices', error);
    }
  }

  /**
   * Carry a saved off choice for the retired preview into the setting, then
   * remove the saved choice. A key that is already set (by the operator, or
   * by an earlier start whose removal failed) is never changed. A saved on
   * choice needs no write, since the setting defaults on, and is only
   * removed. When the saved choices cannot be read nothing is written and the
   * next start tries again; until then {@link enabled} selects off. A failed
   * write throws, leaving the saved choice to decide until a later start.
   */
  async migrateSavedPreviewChoice(): Promise<ChatHostImagesMigration> {
    let saved: boolean | undefined;
    try {
      saved = this.deps.savedPreviewChoice();
    } catch (error) {
      this.deps.logger.warn(
        'Chat images from the host: the saved preview choice could not be read; it stays off until it can be',
        { error },
      );
      return 'saved-choice-unreadable';
    }
    if (saved === undefined) return 'nothing-to-migrate';
    let migrated = false;
    if (saved === false)
      await this.deps.mutateAppConfig((current) => {
        if (current.chatHostImages !== undefined) return {};
        migrated = true;
        return { chatHostImages: false };
      });
    await this.deps.forgetSavedPreviewChoice();
    if (!migrated) return saved ? 'saved-on-removed' : 'already-set';
    this.deps.logger.info(
      'Chat images from the host: kept the saved off choice as a Station setting',
    );
    return 'migrated-off';
  }

  private unreadable(what: string, error: unknown): false {
    if (!this.reportedUnreadable) {
      this.reportedUnreadable = true;
      this.deps.logger.warn(
        `Chat images from the host: ${what} could not be read; treating the setting as off`,
        { error },
      );
    }
    return false;
  }
}
