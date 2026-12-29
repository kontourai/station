import {
  type IsolatedRepairStop,
  isolatedRepairStopWords,
} from '@kontourai/station-contracts/isolated-repair';

/** Why Station blocked this Task: its repair stopped, and what helps. */
export function RepairStop({ stop }: { stop: IsolatedRepairStop }) {
  const { word, reason, nextStep } = isolatedRepairStopWords(stop);
  return (
    <section
      className="task-workspace__section"
      aria-labelledby="task-repair-stop"
    >
      <h3 id="task-repair-stop" className="task-workspace__section-title">
        {word}
      </h3>
      <p>{reason}</p>
      <p>{nextStep}</p>
      {stop.detail ? (
        <details className="task-workspace__record-details">
          <summary>Details</summary>
          <p>{stop.detail}</p>
        </details>
      ) : null}
    </section>
  );
}
