import { ElapsedDuration } from '../ElapsedDuration';

export function WorkRunDuration({
  startedAt,
  quietSince,
  className,
  descriptionId,
  highlightQuiet = false,
  afterWord = false,
}: {
  startedAt?: number;
  quietSince?: number;
  className?: string;
  descriptionId?: string;
  highlightQuiet?: boolean;
  /** "Quiet" already stands right before it, so only its time follows. */
  afterWord?: boolean;
}) {
  const onlyQuiet = afterWord && quietSince !== undefined;
  const quiet = quietSince !== undefined && (
    <>
      {!onlyQuiet && (startedAt === undefined ? 'quiet ' : ' · quiet ')}
      <ElapsedDuration since={quietSince} mode="compact" />
    </>
  );
  return (
    <>
      <span aria-hidden="true" className={className}>
        {startedAt !== undefined && !onlyQuiet && (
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
