import { ElapsedDuration } from '../ElapsedDuration';

export function WorkRunDuration({
  startedAt,
  quietSince,
  className,
  descriptionId,
  afterWord = false,
}: {
  startedAt?: number;
  quietSince?: number;
  className?: string;
  descriptionId?: string;
  /** "Quiet" already stands right before it, so only its time follows. */
  afterWord?: boolean;
}) {
  return (
    <>
      <span aria-hidden="true" className={className}>
        {afterWord && quietSince !== undefined ? (
          <ElapsedDuration since={quietSince} mode="compact" />
        ) : (
          <>
            {startedAt !== undefined && (
              <ElapsedDuration since={startedAt} mode="compact" />
            )}
            {quietSince !== undefined && (
              <>
                {startedAt === undefined ? 'quiet ' : ' · quiet '}
                <ElapsedDuration since={quietSince} mode="compact" />
              </>
            )}
          </>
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
