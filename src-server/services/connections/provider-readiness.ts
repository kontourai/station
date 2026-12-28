import type { ConnectionInventoryFailure } from '@kontourai/station-contracts/model-inventory';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { sanitizeFreeText } from '@kontourai/station-shared/redaction';
import type {
  ConnectionService,
  ModelProviderAnswer,
} from './connection-service.js';
import { LastKnownAnswers } from './last-known-answers.js';

const NO_ANSWER_AFTER_MS = 12_000;
/** A provider that is slow to start still counts when it answers. */
const ATTEMPT_MS = 32_000;
const FRESH_MS = 30_000;
const RETRY_DELAYS_MS = [15_000, 60_000, 300_000];

interface ProviderRow {
  id: string;
  settings: string;
  answer?: ModelProviderAnswer;
}

/**
 * How every provider stands and which models it offers, without waiting for
 * any. For showing only: whoever sends a message to one asks it then.
 *
 * Only what a provider answered is remembered. The saved record is read each
 * time, so a new name or a finished test shows at once.
 */
export class ProviderReadiness {
  private readonly answers: LastKnownAnswers<ProviderRow>;

  constructor(
    private readonly connections: Pick<
      ConnectionService,
      'savedModelProviders' | 'askModelProvider' | 'describeModelProvider'
    >,
    changed: () => void,
  ) {
    this.answers = new LastKnownAnswers({
      saved: async () => this.connections.savedModelProviders(),
      version: ({ settings }) => settings,
      check: async (row, signal) => ({
        ...row,
        answer: await this.connections.askModelProvider(row.id, signal),
      }),
      changed,
      limitMs: NO_ANSWER_AFTER_MS,
      attemptMs: ATTEMPT_MS,
      freshMs: FRESH_MS,
      retryDelaysMs: RETRY_DELAYS_MS,
    });
  }

  /** `failures` names each saved provider that Station could not read. */
  async list(): Promise<{
    connections: ConnectionConfig[];
    failures: ConnectionInventoryFailure[];
  }> {
    const connections: ConnectionConfig[] = [];
    const failures: ConnectionInventoryFailure[] = [];
    for (const { row, readiness } of await this.answers.read()) {
      const answer = readiness ? undefined : row.answer;
      if (answer?.failure) {
        failures.push(answer.failure);
        continue;
      }
      try {
        const provider = this.connections.describeModelProvider(row.id, answer);
        if (provider)
          connections.push(
            readiness && provider.enabled
              ? { ...provider, status: 'degraded', readiness }
              : provider,
          );
      } catch (error) {
        failures.push({
          connectionId: row.id,
          name: row.id,
          reason:
            error instanceof Error
              ? sanitizeFreeText(error.message)
              : 'This connection could not be read.',
        });
      }
    }
    return { connections, failures };
  }

  askAgain(id: string): Promise<void> {
    return this.answers.askAgain(id);
  }

  dispose(): void {
    this.answers.dispose();
  }
}
