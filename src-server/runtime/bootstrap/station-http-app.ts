import type { Env, Hono } from 'hono';
import type { BlankSchema } from 'hono/types';

/**
 * The Hono app every Station route mounts on (#6642).
 *
 * Station owns this type so route files depend on Hono, not on the agent
 * framework that currently builds the app. VoltAgent's `createVoltAgentApp`
 * still constructs it today; `framework-route-hits.ts` and
 * `runtime-initialize.ts` keep the compiler checking that VoltAgent's app
 * satisfies it, so the coupling stays in the one framework seam
 * (`frameworks/voltagent-hono-runtime.ts`).
 */
export type StationHttpApp = Hono<Env, BlankSchema, '/'>;
