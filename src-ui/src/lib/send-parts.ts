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

/** A part didn't arrive in time, or not at all. Nothing was sent. */
export class SendPartMissingError extends TypeError {
  override readonly name = 'SendPartMissingError';
  constructor(
    /** Station answers, but no longer has this page's file. */
    readonly needsReload: boolean,
    options?: ErrorOptions,
  ) {
    super(
      needsReload
        ? 'This page has to be reloaded first.'
        : 'Station isn’t answering right now.',
      options,
    );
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

function sendPart<Module extends object>(
  file: string,
  load: () => Promise<Module>,
): () => Promise<Module> {
  const chunk = retryableUiChunk(file, load, () => true);
  const fetched = async () => {
    try {
      return await chunk.load();
    } catch (cause) {
      if (!(await stationAnswers()))
        throw new SendPartMissingError(false, { cause });
    }
    // It is back. A browser keeps a failed file as failed, so this asks under
    // another address; failing again, the file is gone.
    return chunk.load().catch((cause: unknown) => {
      throw new SendPartMissingError(true, { cause });
    });
  };
  return () =>
    new Promise((resolve, reject) => {
      // One that hangs goes on, and is there for a later message.
      const timer = setTimeout(
        () => reject(new SendPartMissingError(false)),
        PART_WAIT_MS,
      );
      fetched()
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
}

export const loadSendPart = {
  quotes: sendPart(
    'quote-composition',
    () => import('../utils/quote-composition'),
  ),
  mentions: sendPart(
    'composer-mention-wire',
    () => import('../components/chat/composer-mention-wire'),
  ),
  citations: sendPart('citations', () => import('../utils/citations')),
  queue: sendPart('outboundQueue', () => import('./outboundQueue')),
  delivery: sendPart('deliveryLookup', () => import('./deliveryLookup')),
  dispatch: sendPart(
    'composerForegroundDispatch',
    () => import('./composerForegroundDispatch'),
  ),
  autopilot: sendPart('startAutopilot', () => import('./startAutopilot')),
};

/** Fetches them ahead of the first message. One that fails is asked for again at Send. */
export function preloadSendParts(): void {
  for (const load of Object.values(loadSendPart)) load().catch(() => undefined);
}
