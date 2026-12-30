import { type Context, Hono } from 'hono';
import {
  bootPayloadSectionErrors,
  bootPayloadServed,
} from '../../telemetry/metrics.js';
import { raceWithSignal } from '../../utils/bounded-async.js';

const BOOT_PAYLOAD_VERSION = 1;

/**
 * An installed App can answer this in Station's place. One that is slow or
 * silent must not hold the first screen: its section is then missing, which
 * says "not known", and the page asks for it itself. The sign-in an App shows
 * has the same limit in its own route, which also says who is silent.
 */
const ANSWERED_BY_AN_APP: ReadonlySet<string> = new Set(['branding']);
const APP_LIMIT_MS = 1_000;

/** Each provider receives the boot request, so a section can answer per caller. */
type BootSection = (c: Context) => Promise<unknown>;

export interface BootPayloadProviders {
  auth: BootSection;
  config: BootSection;
  capabilities: BootSection;
  branding: BootSection;
  agents: BootSection;
  projects: BootSection;
}

/**
 * A best-effort, cache-seeding read. The apps hold their first screen for it,
 * so a section answers from this computer and never asks another one: a model
 * list, for one, is left out and the page asks for it itself.
 */
export function createBootRoutes(providers: BootPayloadProviders) {
  const app = new Hono();
  app.get('/', async (c) => {
    const entries = await Promise.all(
      Object.entries(providers).map(async ([name, read]) => {
        try {
          const answer = read(c);
          return [
            name,
            {
              data: ANSWERED_BY_AN_APP.has(name)
                ? await raceWithSignal(
                    answer,
                    AbortSignal.timeout(APP_LIMIT_MS),
                  )
                : await answer,
            },
          ] as const;
        } catch {
          bootPayloadSectionErrors.add(1, { section: name });
          return [name, { error: true }] as const;
        }
      }),
    );
    bootPayloadServed.add(1);
    return c.json({
      version: BOOT_PAYLOAD_VERSION,
      sharedRealtime: true,
      sections: Object.fromEntries(entries),
    });
  });
  return app;
}
