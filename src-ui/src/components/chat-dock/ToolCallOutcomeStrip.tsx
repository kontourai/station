import type { SessionInventoryV2Row } from '@kontourai/station-contracts/session-inventory';
import { AtLeastCount } from '../AtLeastCount';
import { Button } from '../Button';
import { Count } from '../Count';
import { StatusChip } from '../StatusChip';

const outcomes = [
  { id: 'succeeded', label: 'Succeeded', tone: 'positive' },
  { id: 'failed', label: 'Failed', tone: 'negative' },
  { id: 'cancelled', label: 'Cancelled', tone: 'neutral' },
  { id: 'unresolved', label: 'No result', tone: 'neutral' },
] as const;

function OutcomeCount({ value, partial }: { value: number; partial: boolean }) {
  return partial ? <AtLeastCount value={value} /> : <Count value={value} />;
}

export function ToolCallOutcomeStrip({
  items,
  partial,
  onOpen,
  onOpenOutcome,
}: {
  items: readonly SessionInventoryV2Row[];
  partial: boolean;
  onOpen?: () => void;
  /** Opens the calls with one outcome, as ChatWork's chips did. */
  onOpenOutcome?: (
    outcome: (typeof outcomes)[number]['id'],
    label: string,
  ) => void;
}) {
  const results = items.flatMap((row) =>
    row.kind === 'thread-tool-result' ? [row.terminalStatus] : [],
  );
  const label = (
    <>
      Tool calls · <OutcomeCount value={results.length} partial={partial} />
    </>
  );
  return (
    <section aria-label="Tool call outcomes">
      <h4>
        {onOpen ? (
          <Button size="sm" variant="ghost" onClick={onOpen}>
            {label}
          </Button>
        ) : (
          label
        )}
      </h4>
      <div className="chat-details-work__chips">
        {outcomes.map(({ id, label: outcome, tone }) => {
          const value = results.filter((result) => result === id).length;
          return onOpenOutcome && value > 0 ? (
            <Button
              key={id}
              size="sm"
              variant="ghost"
              data-outcome={id}
              onClick={() => onOpenOutcome(id, outcome)}
            >
              <StatusChip tone={tone}>
                {outcome} <OutcomeCount value={value} partial={partial} />
              </StatusChip>
            </Button>
          ) : (
            <StatusChip tone={tone} key={id}>
              {outcome} <OutcomeCount value={value} partial={partial} />
            </StatusChip>
          );
        })}
      </div>
    </section>
  );
}
