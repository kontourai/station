import { type ReactNode, useId, useState } from 'react';
import type { FlowGateVerdictInfo } from '../../contexts/active-chats-state';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import {
  describeFlowGateVerdict,
  FlowGateVerdictCard,
} from '../flow/FlowGateVerdictCard';
import { ResponsiveSurfaceActions } from '../ResponsiveDialogSurface';
import '../detail-layout.css';
import './verification-proof-strip.css';

export type VerificationProofCheck = {
  id: string;
  label: ReactNode;
} & (
  | { details: ReactNode }
  | {
      ran: ReactNode;
      code: ReactNode;
      proof: ReactNode;
      actions?: ReactNode;
    }
);

export function VerificationProofStrip({
  checks,
}: {
  checks: readonly VerificationProofCheck[];
}) {
  const id = useId();
  const [open, setOpen] = useState<string>();
  if (!checks.length) return null;

  return (
    <section className="verification-proof-strip" aria-labelledby={id}>
      <div className="detail-heading">
        <h3 id={id}>Verification evidence</h3>
      </div>
      <ul className="verification-proof-strip__checks">
        {checks.map((check, index) => {
          const expanded = open === check.id;
          const trigger = `${id}-check-${index}`;
          const drawer = `${trigger}-details`;
          return (
            <li key={check.id}>
              <DisclosureToggle
                id={trigger}
                className="verification-proof-strip__toggle"
                expanded={expanded}
                controls={drawer}
                onToggle={() => setOpen(expanded ? undefined : check.id)}
              >
                {check.label}
              </DisclosureToggle>
              <section
                id={drawer}
                aria-labelledby={trigger}
                className="verification-proof-strip__drawer"
                hidden={!expanded}
              >
                {expanded &&
                  ('details' in check ? (
                    check.details
                  ) : (
                    <>
                      <div>
                        <h4>What ran</h4>
                        {check.ran}
                      </div>
                      <div>
                        <h4>On what exact code</h4>
                        {check.code}
                      </div>
                      <div>
                        <h4>What it proves</h4>
                        {check.proof}
                      </div>
                      {check.actions && (
                        <ResponsiveSurfaceActions>
                          {check.actions}
                        </ResponsiveSurfaceActions>
                      )}
                    </>
                  ))}
              </section>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function VerificationCodeProvenance({
  baseSha,
  headSha,
  workspaceDigest,
}: {
  baseSha?: string;
  headSha?: string;
  workspaceDigest?: string;
}) {
  if (!baseSha && !headSha && !workspaceDigest)
    return <p>Code revision was not recorded.</p>;
  return (
    <>
      <dl className="verification-proof-strip__provenance">
        {baseSha && (
          <>
            <dt>Base commit</dt>
            <dd>
              <code>{baseSha}</code>
            </dd>
          </>
        )}
        {headSha && (
          <>
            <dt>HEAD commit</dt>
            <dd>
              <code>{headSha}</code>
            </dd>
          </>
        )}
        {workspaceDigest && (
          <>
            <dt>Workspace digest</dt>
            <dd>
              <code>{workspaceDigest}</code>
            </dd>
          </>
        )}
      </dl>
      {workspaceDigest && (
        <p>A changed workspace digest requires a fresh check.</p>
      )}
    </>
  );
}

export function flowGateProofCheck({
  id,
  verdict,
  recorded,
  historical,
  recordedExceptionId,
  standing,
  code,
  limits,
  onCopy,
  onInspect,
}: {
  id: string;
  verdict: FlowGateVerdictInfo;
  recorded?: ReactNode;
  historical?: boolean;
  recordedExceptionId?: string;
  standing?: ReactNode;
  code?: ReactNode;
  limits?: ReactNode;
  onCopy?: (text: string) => void;
  onInspect?: () => void;
}): VerificationProofCheck {
  const { observed, title } = describeFlowGateVerdict(verdict, historical);
  return {
    id,
    label: (
      <>
        {verdict.gateId && <>{verdict.gateId} · </>}
        {title}
        {standing && <> {standing}</>}
      </>
    ),
    ran: (
      <>
        <p>
          Flow run <code>{verdict.runId}</code>
        </p>
        {recorded}
      </>
    ),
    code: code ?? <VerificationCodeProvenance />,
    proof: (
      <>
        <FlowGateVerdictCard
          verdict={verdict}
          onCopy={onCopy}
          historical={historical}
          recordedExceptionId={recordedExceptionId}
        />
        {limits}
      </>
    ),
    actions: onInspect && (
      <Button size="sm" onClick={onInspect}>
        {observed === 'route-back' ? 'Inspect route-back' : 'Open Flow run'}
      </Button>
    ),
  };
}
