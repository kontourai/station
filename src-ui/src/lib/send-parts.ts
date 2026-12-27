import { retryableUiChunk } from './retryableUiChunk';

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
 * @param file The part's file name, to ask for it under another address once
 * it failed. Left out for a part that remembers something: a second copy of it
 * would know nothing of the first, and could send a message twice.
 */
function sendPart<Module extends object>(
  load: () => Promise<Module>,
  file?: string,
): () => Promise<Module> {
  const chunk = file ? retryableUiChunk(file, load, () => true) : { load };
  const fetched = async () => {
    try {
      return await chunk.load();
    } catch (cause) {
      if (!(await stationAnswers()))
        throw new SendPartMissingError('away', { cause });
    }
    // It is back. A browser may keep a failed file as failed, so this asks
    // under another address; failing again, only a new page has it.
    return chunk.load().catch((cause: unknown) => {
      throw new SendPartMissingError('gone', { cause });
    });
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
  quotes: sendPart(
    () => import('../utils/quote-composition'),
    'quote-composition',
  ),
  mentions: sendPart(
    () => import('../components/chat/composer-mention-wire'),
    'composer-mention-wire',
  ),
  citations: sendPart(() => import('../utils/citations'), 'citations'),
  queue: sendPart(() => import('./outboundQueue')),
  delivery: sendPart(() => import('./deliveryLookup'), 'deliveryLookup'),
  dispatch: sendPart(
    () => import('./composerForegroundDispatch'),
    'composerForegroundDispatch',
  ),
  autopilot: sendPart(() => import('./startAutopilot'), 'startAutopilot'),
};

/**
 * Fetches them ahead of the first message. One that fails is asked for again
 * at Send. Only parts nobody else needs: a browser may keep a failed file as
 * failed, and a screen must not go missing because this asked too early.
 */
export function preloadSendParts(): void {
  const { quotes, mentions, dispatch, autopilot } = loadSendPart;
  for (const load of [quotes, mentions, dispatch, autopilot])
    load().catch(() => undefined);
}
