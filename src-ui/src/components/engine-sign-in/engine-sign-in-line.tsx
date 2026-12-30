import { engineAsksForSignIn } from '@kontourai/station-contracts/tool';
import type { ReactNode } from 'react';
import { LazyBoundary } from '../LazyBoundary';

const loadLine = () =>
  import('./EngineSignInLine').then((module) => ({
    default: module.EngineSignInLine,
  }));

type Engines = readonly (Parameters<typeof engineAsksForSignIn>[0] & {
  name: string;
})[];

/**
 * "Claude Code needs you to sign in. Sign in", if that is so for the engine
 * `engineId`, or nothing. Its code is only fetched where it is shown.
 */
export function engineSignInLine(
  engines: Engines,
  engineId: string | undefined,
  messageKept = false,
): ReactNode {
  const engine = engines.find(({ id }) => id === engineId);
  return engine && engineAsksForSignIn(engine) ? (
    <LazyBoundary
      load={loadLine}
      componentProps={{
        engineId: engine.id,
        engineName: engine.name,
        messageKept,
      }}
      pending={null}
      surface={{ id: 'engine-sign-in', label: 'the sign-in' }}
    />
  ) : undefined;
}
