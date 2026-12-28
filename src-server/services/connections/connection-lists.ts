import type { ConnectionService } from './connection-service.js';
import { EngineReadiness } from './engine-readiness.js';
import { ProviderReadiness } from './provider-readiness.js';

/** The engines and providers a page lists, as far as they are known now. */
export class ConnectionLists {
  readonly engines: EngineReadiness;
  readonly providers: ProviderReadiness;

  constructor(
    connections: ConnectionService,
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
