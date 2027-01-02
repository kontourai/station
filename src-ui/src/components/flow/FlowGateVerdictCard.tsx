import { isUnevaluatedFlowGateObservation } from '@kontourai/station-contracts/runtime-events';
import type { FlowGateVerdictInfo } from '../../contexts/active-chats-state';
import { FlowGateDiagnostics } from './FlowGateDiagnostics';
import './flow-events.css';

const VERDICT_TITLES: Record<FlowGateVerdictInfo['verdict'], string> = {
  pass: 'Flow gate passed',
  'route-back': 'Flow gate routed work back',
  block: 'Flow gate blocked completion',
  wait: 'Flow gate waiting on expectations',
  'not-evaluated': 'No gate evaluation',
};

export function describeFlowGateVerdict(
  verdict: FlowGateVerdictInfo,
  historical = false,
) {
  const observed = isUnevaluatedFlowGateObservation(verdict)
    ? 'not-evaluated'
    : verdict.verdict;
  const title = VERDICT_TITLES[observed];
  return {
    observed,
    title: historical ? `Original verdict · ${title}` : title,
  };
}

interface FlowGateVerdictCardProps {
  verdict: FlowGateVerdictInfo;
  onCopy?: (text: string) => void;
  historical?: boolean;
  recordedExceptionId?: string;
}

export function FlowGateVerdictCard({
  verdict,
  onCopy,
  historical,
  recordedExceptionId,
}: FlowGateVerdictCardProps) {
  const { observed, title } = describeFlowGateVerdict(verdict, historical);
  const summary =
    observed === 'not-evaluated' && verdict.verdict === 'pass'
      ? 'No gate outcome was recorded.'
      : verdict.summary;
  const attemptLabel =
    verdict.attempt != null && verdict.maxAttempts != null
      ? `attempt ${verdict.attempt} of ${verdict.maxAttempts}`
      : verdict.attempt != null
        ? `attempt ${verdict.attempt}`
        : null;

  return (
    <section
      className={
        historical && observed === 'pass'
          ? 'flow-gate-card'
          : `flow-gate-card flow-gate-card--${observed}`
      }
      aria-label={`Flow gate verdict: ${observed}`}
    >
      <div className="flow-gate-card__header">
        <span className="flow-gate-card__title">{title}</span>
        {verdict.verdict === 'route-back' && attemptLabel && (
          <span className="flow-gate-card__attempt">{attemptLabel}</span>
        )}
      </div>

      {summary && <p className="flow-gate-card__summary">{summary}</p>}

      <FlowGateDiagnostics details={verdict.diagnostics} />

      {verdict.verdict === 'route-back' && (
        <>
          {verdict.nextAction && (
            <div className="flow-gate-card__guidance">{verdict.nextAction}</div>
          )}
          {verdict.routeBackTo && (
            <div className="flow-gate-card__meta">
              Routed back to step: <strong>{verdict.routeBackTo}</strong>
            </div>
          )}
        </>
      )}

      {recordedExceptionId ? (
        <p className="flow-gate-card__exception">
          Recorded exception <code>{recordedExceptionId}</code>
        </p>
      ) : (
        !historical &&
        verdict.verdict === 'block' &&
        verdict.exceptionRequired && (
          <p className="flow-gate-card__exception">
            A human-accepted exception is required to proceed.
          </p>
        )
      )}

      {(verdict.verdict === 'wait' ||
        verdict.verdict === 'block' ||
        verdict.verdict === 'route-back') &&
        verdict.missing &&
        verdict.missing.length > 0 && (
          <>
            <div className="flow-gate-card__meta">Missing expectations:</div>
            <ul className="flow-gate-card__missing">
              {verdict.missing.map((expectation) => (
                <li key={expectation}>{expectation}</li>
              ))}
            </ul>
          </>
        )}

      {(verdict.verdict === 'pass' || verdict.verdict === 'not-evaluated') &&
        verdict.reportPaths && (
          <div className="flow-gate-card__reports">
            <ReportPathRow
              label="Run report (markdown)"
              path={verdict.reportPaths.markdown}
              onCopy={onCopy}
            />
            <ReportPathRow
              label="Run report (json)"
              path={verdict.reportPaths.json}
              onCopy={onCopy}
            />
          </div>
        )}

      {verdict.gateId && (
        <div className="flow-gate-card__meta">Gate: {verdict.gateId}</div>
      )}
    </section>
  );
}

function ReportPathRow({
  label,
  path,
  onCopy,
}: {
  label: string;
  path: string;
  onCopy?: (text: string) => void;
}) {
  return (
    <div className="flow-gate-card__report">
      <span className="flow-gate-card__report-path" title={label}>
        {path}
      </span>
      {onCopy && (
        <button
          type="button"
          className="flow-gate-card__copy-btn"
          onClick={() => onCopy(path)}
          title={`Copy ${label} path`}
          aria-label={`Copy ${label} path`}
        >
          Copy path
        </button>
      )}
    </div>
  );
}
