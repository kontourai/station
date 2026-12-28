import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import type { ConnectionService } from './connection-service.js';
import { EngineReadiness, handshakeEnded } from './engine-readiness.js';
import { ProviderReadiness } from './provider-readiness.js';

/** Below the 30 seconds after which the web app's proxy gives a request up. */
const START_LIMIT_MS = 25_000;
const START_LOOK_MS = 250;

/** The engines and providers a page lists, as far as they are known now. */
export class ConnectionLists {
  readonly engines: EngineReadiness;
  readonly providers: ProviderReadiness;

  constructor(
    private readonly connections: ConnectionService,
    /** A list would now read differently. */
    changed: () => void = () => undefined,
    onProvidersChanged: (changed: () => void) => () => void = () => () =>
      undefined,
  ) {
    this.engines = new EngineReadiness(
      connections,
      changed,
      onProvidersChanged,
    );
    this.providers = new ProviderReadiness(connections, changed);
  }

  /**
   * One engine for a start: asked now, whatever is remembered about it, and
   * waited for. Still without an answer at the end, it has `readiness`.
   */
  async readForStart(
    id: string,
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<ConnectionService['readConnection']>>> {
    const giveUpAt = performance.now() + START_LIMIT_MS;
    for (;;) {
      const left = Math.max(1, Math.round(giveUpAt - performance.now()));
      const read = await this.connections.readConnection(id, {
        includeModelCatalog: false,
        includeCommands: false,
        checkTimeoutMs: left,
        signal,
      });
      if (read.status !== 'found') return read;
      const { connection } = read;
      if (connection.kind !== 'agent' || connection.status === 'ready')
        return read;
      // A command's handshake runs by itself; any other was asked just now.
      if (awaitsHandshake(connection) && left > START_LOOK_MS) {
        await new Promise((later) => setTimeout(later, START_LOOK_MS));
        continue;
      }
      // The lists may still say otherwise.
      void this.engines.askAgain(id).catch(() => undefined);
      return awaitsHandshake(connection) ||
        (connection.enabled && connection.config.inspectionPartial === true)
        ? {
            status: 'found',
            connection: { ...connection, readiness: 'no-answer' },
          }
        : read;
    }
  }

  /**
   * A person tests one connection, engine or provider. An engine is checked
   * anew beside it. A provider only afterwards: one that passed its test
   * counts even when it never lists its models.
   */
  async whileTesting<T>(id: string, test: () => Promise<T>): Promise<T> {
    await this.engines.askAgain(id);
    try {
      return await test();
    } finally {
      await this.providers.askAgain(id);
    }
  }

  dispose(): void {
    this.engines.dispose();
    this.providers.dispose();
  }
}

function awaitsHandshake(connection: ConnectionConfig): boolean {
  return (
    connection.enabled &&
    connection.type === 'acp' &&
    connection.config.signInRefused !== true &&
    !handshakeEnded(connection.config.acpProbeStatus)
  );
}
