// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest';
import { isSupervisedEnvironment } from '../../runtime/bootstrap/supervisor-link.js';
import {
  BOOT_INTERNAL_SECRET_ENV_KEYS,
  childProcessEnvironment,
  scrubBootInternalSecrets,
} from '../child-process-environment.js';
import { INTERNAL_API_TOKEN_ENV } from '../internal-api-token.js';

const UI_BOOTSTRAP_TOKEN_ENV = 'STATION_UI_BOOTSTRAP_TOKEN';

describe('childProcessEnvironment', () => {
  const priorToken = process.env[INTERNAL_API_TOKEN_ENV];
  const priorBootstrap = process.env[UI_BOOTSTRAP_TOKEN_ENV];

  afterEach(() => {
    if (priorToken === undefined) delete process.env[INTERNAL_API_TOKEN_ENV];
    else process.env[INTERNAL_API_TOKEN_ENV] = priorToken;
    if (priorBootstrap === undefined)
      delete process.env[UI_BOOTSTRAP_TOKEN_ENV];
    else process.env[UI_BOOTSTRAP_TOKEN_ENV] = priorBootstrap;
  });

  it('enumerates the boot-internal secrets lifecycle injects', () => {
    expect([...BOOT_INTERNAL_SECRET_ENV_KEYS]).toEqual([
      INTERNAL_API_TOKEN_ENV,
      UI_BOOTSTRAP_TOKEN_ENV,
    ]);
  });

  it('strips Station credentials and aliases while retaining the engine credential', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(
        scrubBootInternalSecrets(
          {
            STATION_TELEMETRY_API_KEY: 'legacy-collector',
            STATION_OTEL_API_KEY: 'collector',
            STATION_USAGE_TELEMETRY_KEY: 'legacy-usage',
            STATION_PRODUCT_TELEMETRY_KEY: 'usage',
            Station_UI_Bootstrap_Token: 'bootstrap',
            STATION_CONTROL_CALLER_TOKEN: 'caller',
            STATION_INTERNAL_TENANT: 'tenant',
            ANTHROPIC_API_KEY: 'engine',
          },
          platform,
        ),
      ).toEqual({ ANTHROPIC_API_KEY: 'engine' });
    }
  });

  it('scrubs the server compile cache from layered child environments', () => {
    expect(
      childProcessEnvironment({ NODE_COMPILE_CACHE: '/server/cache' }),
    ).not.toHaveProperty('NODE_COMPILE_CACHE');
    expect(
      scrubBootInternalSecrets({
        NODE_COMPILE_CACHE: '/server/cache',
        KEEP: 'yes',
      }),
    ).toEqual({ KEEP: 'yes' });
  });

  it('does not pass the supervisor-only STATION_STDOUT_LOGS to a child (#2327)', () => {
    const env = childProcessEnvironment({ STATION_STDOUT_LOGS: '0' });
    expect(env).not.toHaveProperty('STATION_STDOUT_LOGS');
    expect(
      scrubBootInternalSecrets({ STATION_STDOUT_LOGS: '0', KEEP: 'yes' }),
    ).toEqual({ KEEP: 'yes' });
  });

  it('does not pass the supervision markers to a child: a Station started from a terminal is not supervised (#2674)', () => {
    const markers = {
      STATION_SUPERVISOR_PID: '4242',
      STATION_SUPERVISOR_BIRTH: 'birth-a',
      STATION_SERVICE_MANAGED: '1',
      // #2675 D: which install's updates this server may queue.
      STATION_SERVICE_LAUNCHER: '{"protocol":1}',
    };
    expect(scrubBootInternalSecrets({ ...markers, KEEP: 'yes' })).toEqual({
      KEEP: 'yes',
    });
    const env = childProcessEnvironment(markers);
    expect(env).not.toHaveProperty('STATION_SUPERVISOR_PID');
    expect(env).not.toHaveProperty('STATION_SUPERVISOR_BIRTH');
    expect(env).not.toHaveProperty('STATION_SERVICE_MANAGED');
    expect(env).not.toHaveProperty('STATION_SERVICE_LAUNCHER');
  });

  it('does not pass the desktop sidecar discovery request to a child: a Station started from its terminal does not publish as the sidecar', () => {
    expect(
      scrubBootInternalSecrets({
        STATION_PUBLISH_ACTIVE_LOCAL: '1',
        KEEP: 'yes',
      }),
    ).toEqual({ KEEP: 'yes' });
    expect(
      childProcessEnvironment({ STATION_PUBLISH_ACTIVE_LOCAL: '1' }),
    ).not.toHaveProperty('STATION_PUBLISH_ACTIVE_LOCAL');
  });

  it('does not pass the process supervisor generation markers to a child: a Station started there does not believe it is a forked generation', () => {
    // Literal names, pinned independently of the protocol constants.
    const markers = {
      STATION_SUPERVISOR_IPC: '1',
      STATION_SUPERVISOR_GENERATION: '3',
      STATION_SUPERVISOR_PID: '4242',
    };
    expect(scrubBootInternalSecrets({ ...markers, KEEP: 'yes' })).toEqual({
      KEEP: 'yes',
    });
    const env = childProcessEnvironment(markers);
    expect(env).not.toHaveProperty('STATION_SUPERVISOR_IPC');
    expect(env).not.toHaveProperty('STATION_SUPERVISOR_GENERATION');
    // The same check the core's entry point uses to decide it must park.
    expect(isSupervisedEnvironment(markers)).toBe(true);
    expect(isSupervisedEnvironment(env)).toBe(false);
  });

  it('scrubs the internal API token and UI-bootstrap token from a copy', () => {
    process.env[INTERNAL_API_TOKEN_ENV] = 'server-internal-token';
    process.env[UI_BOOTSTRAP_TOKEN_ENV] = 'server-bootstrap-token';
    const env = childProcessEnvironment({ KEEP: 'yes' });
    expect(env.KEEP).toBe('yes');
    expect(env).not.toHaveProperty(INTERNAL_API_TOKEN_ENV);
    expect(env).not.toHaveProperty(UI_BOOTSTRAP_TOKEN_ENV);
    expect(process.env[INTERNAL_API_TOKEN_ENV]).toBe('server-internal-token');
  });

  it('does not let extra re-inject a boot-internal secret', () => {
    const env = childProcessEnvironment({
      [INTERNAL_API_TOKEN_ENV]: 'injected-from-child-request',
      [UI_BOOTSTRAP_TOKEN_ENV]: 'injected-bootstrap',
    });
    expect(
      env,
      'STATION_INTERNAL_API_TOKEN survived childProcessEnvironment',
    ).not.toHaveProperty(INTERNAL_API_TOKEN_ENV);
    expect(env).not.toHaveProperty(UI_BOOTSTRAP_TOKEN_ENV);
  });

  it('scrubBootInternalSecrets copies and deletes without touching the source', () => {
    const source = {
      SAFE: '1',
      [INTERNAL_API_TOKEN_ENV]: 'secret',
    };
    const scrubbed = scrubBootInternalSecrets(source);
    expect(scrubbed.SAFE).toBe('1');
    expect(scrubbed).not.toHaveProperty(INTERNAL_API_TOKEN_ENV);
    expect(source[INTERNAL_API_TOKEN_ENV]).toBe('secret');
  });
});
