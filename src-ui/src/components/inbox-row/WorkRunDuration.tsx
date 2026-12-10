import { ElapsedDuration } from '../ElapsedDuration';

export function WorkRunDuration({
  startedAt,
  quietSince,
  className,
  descriptionId,
  highlightQuiet = false,
}: {
  startedAt?: number;
  quietSince?: number;
  className?: string;
  descriptionId?: string;
  highlightQuiet?: boolean;
}) {
  const quiet = quietSince !== undefined && (
    <>
      {startedAt === undefined ? 'quiet ' : ' · quiet '}
      <ElapsedDuration since={quietSince} mode="compact" />
    </>
  );
  return (
    <>
      <span aria-hidden="true" className={className}>
        {startedAt !== undefined && (
          <ElapsedDuration since={startedAt} mode="compact" />
        )}
        {highlightQuiet && quiet ? (
          <span className="work-run-duration__quiet">{quiet}</span>
        ) : (
          quiet
        )}
      </span>
      <span
        id={descriptionId}
        className="sr-only"
        aria-hidden={!!descriptionId}
      >
        {startedAt !== undefined && (
          <>
            {'Running for '}
            <ElapsedDuration since={startedAt} mode="spoken" />
          </>
        )}
        {quietSince !== undefined && (
          <>
            {startedAt === undefined ? 'Quiet for ' : ', quiet for '}
            <ElapsedDuration since={quietSince} mode="spoken" />
          </>
        )}
      </span>
    </>
  );
}
