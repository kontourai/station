import type { SessionInventoryV2Row } from '@kontourai/station-contracts/session-inventory';
import { Button } from '../Button';
import { Count } from '../Count';
import { StatusChip } from '../StatusChip';

const outcomes = [
  { id: 'succeeded', label: 'Succeeded', tone: 'positive' },
  { id: 'failed', label: 'Failed', tone: 'negative' },
  { id: 'cancelled', label: 'Cancelled', tone: 'neutral' },
  { id: 'unresolved', label: 'No result', tone: 'neutral' },
] as const;

export function AtLeastCount({ value }: { value: number }) {
  return (
    <>
      <svg aria-hidden="true" width="0.8em" height="0.8em" viewBox="0 0 12 12">
        <path
          d="M3 1.5 9 5 3 8.5M3 10.5h6"
          stroke="currentColor"
          strokeWidth="1.25"
          fill="none"
        />
      </svg>{' '}
      <Count value={value} aria-hidden />
      <span className="sr-only">at least {value}</span>
    </>
  );
}

function OutcomeCount({ value, partial }: { value: number; partial: boolean }) {
  return partial ? <AtLeastCount value={value} /> : <Count value={value} />;
}

export function ToolCallOutcomeStrip({
  items,
  partial,
  onOpen,
}: {
  items: readonly SessionInventoryV2Row[];
  partial: boolean;
  onOpen?: () => void;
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
        {outcomes.map(({ id, label: outcome, tone }) => (
          <StatusChip tone={tone} key={id}>
            {outcome}{' '}
            <OutcomeCount
              value={results.filter((result) => result === id).length}
              partial={partial}
            />
          </StatusChip>
        ))}
      </div>
    </section>
  );
}
