import { useState } from 'react';
import { Button } from '../Button';
import type { Frame, Point } from './frames';

interface Props {
  frames: Frame[];
  locked: boolean;
  answer?: { point?: Point; text: string };
  point?: Point;
  setPoint: (point?: Point) => void;
  remove: (frame: Frame) => void;
  retake?: () => void;
}
export function ScreenReview({
  frames,
  locked,
  answer,
  point,
  setPoint,
  remove,
  retake,
}: Props) {
  const last = frames.at(-1);
  const [selected, setSelected] = useState<Frame>();
  const shown =
    !answer && !locked && selected && frames.includes(selected)
      ? selected
      : last;
  const marker = shown === last ? (answer ? answer.point : point) : undefined;
  return (
    <>
      {shown && (
        <div className="visual-assist__preview">
          <button
            type="button"
            className="visual-assist__picture"
            aria-label={
              shown === last
                ? 'Mark a point on the last picture'
                : 'Earlier picture'
            }
            disabled={locked || !!answer || shown !== last}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setPoint(
                event.detail === 0
                  ? { x: 50, y: 50 }
                  : {
                      x: Math.round(
                        (100 * (event.clientX - box.left)) / box.width,
                      ),
                      y: Math.round(
                        (100 * (event.clientY - box.top)) / box.height,
                      ),
                    },
              );
            }}
          >
            <img alt="Screen to share" src={shown.url} />
            {marker && (
              <span
                role="img"
                className="visual-assist__point"
                aria-label={answer?.point ? 'Guide target' : 'Your point'}
                style={{ left: `${marker.x}%`, top: `${marker.y}%` }}
              />
            )}
          </button>
        </div>
      )}
      {!answer && (
        <>
          <div className="visual-assist__row">
            {last && (
              <span>
                {frames.length > 1
                  ? `${frames.length} pictures`
                  : point
                    ? 'Point marked'
                    : 'Tap the picture to point'}
              </span>
            )}
            {retake && (
              <Button disabled={locked} onClick={retake}>
                Retake
              </Button>
            )}
            {frames.length > 1 && shown && (
              <Button
                disabled={locked}
                onClick={() => {
                  remove(shown);
                  setSelected(undefined);
                }}
              >
                Remove picture {frames.indexOf(shown) + 1}
              </Button>
            )}
            {point && shown === last && (
              <Button disabled={locked} onClick={() => setPoint(undefined)}>
                Clear point
              </Button>
            )}
          </div>
          {frames.length > 1 && (
            <div className="visual-assist__row">
              {frames.map((frame, i) => (
                <Button
                  key={frame.at}
                  disabled={locked}
                  aria-label={`View picture ${i + 1}`}
                  aria-pressed={shown === frame}
                  onClick={() =>
                    setSelected(frame === last ? undefined : frame)
                  }
                >
                  <img alt="" src={frame.url} />
                  {((frame.at - frames[0]!.at) / 1000).toFixed(1)}s
                </Button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
