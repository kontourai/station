import type { Env, Hono } from 'hono';
import type { BlankSchema } from 'hono/types';

/**
 * The Hono app every Station route mounts on (#6642). Station builds it
 * itself in `station-http-server.ts` (#6654); no agent framework constructs
 * it or mounts routes on it.
 */
export type StationHttpApp = Hono<Env, BlankSchema, '/'>;
