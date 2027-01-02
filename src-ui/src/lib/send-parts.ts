import { retryableUiChunk } from './retryableUiChunk';
import { missingFile } from './startup-wait';

/**
 * The parts of the app a message needs on its way from the box to Station.
 *
 * They are not in the first download. A tab that fetched one only at Send
 * found nobody to fetch it from while Station restarted, and after an update
 * its file is gone for good. So they are fetched early and quietly
 * (`preloadSendParts`), and asked for again at Send only when that failed.
 */
const PART_WAIT_MS = 5_000;

const WHY = {
  away: 'Station isn’t answering right now.',
  slow: 'Loading took too long.',
  /** Station answers, but no longer has this page's file. */
  gone: 'This page has to be reloaded first.',
};

/** A part didn't arrive in time, or not at all. Nothing was sent. */
export class SendPartMissingError extends TypeError {
  override readonly name = 'SendPartMissingError';
  readonly needsReload: boolean;
  /** The sentence for the person. */
  readonly notice: string;
  constructor(why: keyof typeof WHY, options?: ErrorOptions) {
    super(`A part of the page is missing (${why}).`, options);
    this.needsReload = why === 'gone';
    this.notice = WHY[why];
  }
}

const stationAnswers = () =>
  fetch(new URL('/', window.location.href), {
    method: 'HEAD',
    cache: 'no-store',
  }).then(
    () => true,
    () => false,
  );

/**
 * The build's import helper asks for a file that did not arrive again, always
 * under its own address (`scripts/vite-station-parts.mjs`). So no part is ever
 * here twice: a second copy of the queue would know nothing of the first, and
 * could send a message twice.
 */
function sendPart<Module extends object>(
  load: () => Promise<Module>,
): () => Promise<Module> {
  const chunk = retryableUiChunk(load, () => true);
  const fetched = async () => {
    try {
      return await chunk.load();
    } catch (cause) {
      // Only a file that did not arrive may still come; for the rest it takes
      // a new page.
      const why = !['lost', 'refused'].includes(missingFile(cause)!)
        ? 'gone'
        : (await stationAnswers())
          ? 'slow'
          : 'away';
      throw new SendPartMissingError(why, { cause });
    }
  };
  return () =>
    new Promise((resolve, reject) => {
      // One that hangs goes on, and is there for a later message.
      const timer = setTimeout(
        () => reject(new SendPartMissingError('slow')),
        PART_WAIT_MS,
      );
      fetched()
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
}

export const loadSendPart = {
  quotes: sendPart(() => import('../utils/quote-composition')),
  mentions: sendPart(() => import('../components/chat/composer-mention-wire')),
  citations: sendPart(() => import('../utils/citations')),
  queue: sendPart(() => import('./outboundQueue')),
  delivery: sendPart(() => import('./deliveryLookup')),
  dispatch: sendPart(() => import('./composerForegroundDispatch')),
  autopilot: sendPart(() => import('./startAutopilot')),
};

/**
 * Fetches them ahead of the first message. One that fails is asked for again
 * at Send. Only parts nobody else needs, so a screen never waits for one that
 * was asked for too early.
 */
export function preloadSendParts(): void {
  const { quotes, mentions, dispatch, autopilot } = loadSendPart;
  for (const load of [quotes, mentions, dispatch, autopilot])
    load().catch(() => undefined);
}
