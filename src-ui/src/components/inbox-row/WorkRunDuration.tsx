import { ElapsedDuration } from '../ElapsedDuration';

export function WorkRunDuration({
  startedAt,
  quietSince,
  className,
  descriptionId,
}: {
  startedAt?: number;
  quietSince?: number;
  className: string;
  descriptionId?: string;
}) {
  return (
    <>
      <span aria-hidden="true" className={className}>
        <span>
          {startedAt !== undefined && (
            <ElapsedDuration since={startedAt} mode="compact" />
          )}
          {quietSince !== undefined && (
            <>
              {startedAt === undefined ? 'quiet ' : ' · quiet '}
              <ElapsedDuration since={quietSince} mode="compact" />
            </>
          )}
        </span>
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
