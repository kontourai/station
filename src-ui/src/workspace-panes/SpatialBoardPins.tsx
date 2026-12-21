import type {
  SpatialBoard,
  SpatialBoardPin,
  SpatialBoardResolvedPin,
  WorkReference,
} from '@kontourai/station-contracts';
import {
  useRemoveSpatialBoardPinMutation,
  useReplaceSpatialBoardPinMutation,
} from '@kontourai/station-sdk/spatial-board';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useRef, useState } from 'react';
import { Button } from '../components/Button';
import { StatusChip } from '../components/StatusChip';
import { BoardMutationError } from './SpatialBoardControls';
import { spatialBoardCardBounds } from './spatial-board-geometry';
import {
  PIN_STATE_COPY,
  PIN_STATE_TONE,
  referenceKindLabel,
  referenceLabel,
} from './spatial-board-types';

const WORK_BOARD_PERFORMANCE_BUILD_ENABLED =
  import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE === '1';

function PinResolution({
  resolution,
  reference,
  allowNavigation = true,
}: {
  resolution?: SpatialBoardResolvedPin;
  reference: WorkReference;
  allowNavigation?: boolean;
}) {
  const state = resolution?.state ?? 'NOT_VERIFIED';
  const title = resolution?.title ?? referenceLabel(reference);
  return (
    <div className="spatial-board__pin-content">
      <div className="spatial-board__pin-eyebrow">
        <span aria-hidden="true">◇</span>
        <span>{referenceKindLabel(reference)}</span>
        <span title={PIN_STATE_COPY[state].detail}>
          <StatusChip tone={PIN_STATE_TONE[state]}>
            {PIN_STATE_COPY[state].label}
          </StatusChip>
        </span>
      </div>
      {allowNavigation && resolution?.href ? (
        <a className="spatial-board__pin-title" href={resolution.href}>
          {title}
        </a>
      ) : (
        <strong className="spatial-board__pin-title">{title}</strong>
      )}
      <code title={referenceLabel(reference)}>{referenceLabel(reference)}</code>
    </div>
  );
}

type Drag = {
  pointerId: number;
  startX: number;
  startY: number;
  revision: number;
  zoom: number;
  pin: SpatialBoardPin;
  preview: SpatialBoardPin;
  mode: 'move' | 'resize';
};

function adjustPin(
  pin: SpatialBoardPin,
  mode: Drag['mode'],
  dx: number,
  dy: number,
): SpatialBoardPin {
  return mode === 'move'
    ? { ...pin, x: pin.x + dx, y: pin.y + dy }
    : {
        ...pin,
        ...spatialBoardCardBounds({
          width: pin.width + dx,
          height: pin.height + dy,
        }),
      };
}

/** Local preview only. A single revisioned CAS write happens on pointer-up. */
export function SpatialPin({
  board,
  pin,
  resolution,
}: {
  board: SpatialBoard;
  pin: SpatialBoardPin;
  resolution?: SpatialBoardResolvedPin;
}) {
  const replace = useReplaceSpatialBoardPinMutation();
  const remove = useRemoveSpatialBoardPinMutation();
  const [preview, setPreview] = useState<SpatialBoardPin | null>(null);
  const [selected, setSelected] = useState(false);
  const drag = useRef<Drag | null>(null);
  const displayed = preview ?? pin;
  const cardBounds = spatialBoardCardBounds(displayed);
  const active = selected || drag.current !== null;
  const change = (next: SpatialBoardPin, expectedRevision = board.revision) =>
    replace.mutate({ expectedRevision, pin: next });
  const begin = (event: PointerEvent<HTMLElement>, mode: Drag['mode']) => {
    if (replace.isPending || remove.isPending || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      revision: board.revision,
      zoom: board.camera.zoom,
      pin,
      preview: pin,
      mode,
    };
    setPreview(pin);
  };
  const movePointer = (event: PointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const dx = (event.clientX - active.startX) / active.zoom;
    const dy = (event.clientY - active.startY) / active.zoom;
    const next = adjustPin(active.pin, active.mode, dx, dy);
    active.preview = next;
    setPreview(next);
  };
  const finish = (event: PointerEvent<HTMLElement>, commit: boolean) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const { pin: start, preview: next } = active;
    drag.current = null;
    setPreview(null);
    if (
      commit &&
      (next.x !== start.x ||
        next.y !== start.y ||
        next.width !== start.width ||
        next.height !== start.height)
    )
      change(next, active.revision);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (
      replace.isPending ||
      remove.isPending ||
      !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)
    )
      return;
    event.preventDefault();
    const delta = event.shiftKey ? 20 : 10;
    const dx =
      event.key === 'ArrowRight'
        ? delta
        : event.key === 'ArrowLeft'
          ? -delta
          : 0;
    const dy =
      event.key === 'ArrowDown' ? delta : event.key === 'ArrowUp' ? -delta : 0;
    change(adjustPin(pin, event.shiftKey ? 'resize' : 'move', dx, dy));
  };
  return (
    <article
      className={`spatial-board__pin ${active ? 'spatial-board__pin--selected' : ''}`}
      aria-label={`${referenceKindLabel(pin.reference)} pin ${referenceLabel(pin.reference)}`}
      onFocus={() => setSelected(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setSelected(false);
        }
      }}
      style={{
        left: displayed.x,
        top: displayed.y,
        width: cardBounds.width,
        height: cardBounds.height,
        zIndex: active ? 10_000 : displayed.order + 1,
      }}
    >
      <header className="spatial-board__pin-header">
        <button
          type="button"
          className="spatial-board__move"
          {...(WORK_BOARD_PERFORMANCE_BUILD_ENABLED
            ? { 'data-station-work-board-listener': true }
            : {})}
          disabled={replace.isPending || remove.isPending}
          aria-label={`Move ${referenceLabel(pin.reference)}. Arrow keys move; Shift plus Arrow keys resize.`}
          onKeyDown={onKeyDown}
          onPointerDown={(event) => begin(event, 'move')}
          onPointerMove={movePointer}
          onPointerUp={(event) => finish(event, true)}
          onPointerCancel={(event) => finish(event, false)}
          onLostPointerCapture={(event) => finish(event, false)}
        >
          Drag
        </button>
      </header>
      <div className="spatial-board__pin-main">
        <PinResolution resolution={resolution} reference={pin.reference} />
      </div>
      <footer className="spatial-board__pin-actions">
        <button
          type="button"
          className="spatial-board__resize"
          {...(WORK_BOARD_PERFORMANCE_BUILD_ENABLED
            ? { 'data-station-work-board-listener': true }
            : {})}
          disabled={replace.isPending || remove.isPending}
          aria-label={`Resize ${referenceLabel(pin.reference)}`}
          onPointerDown={(event) => begin(event, 'resize')}
          onPointerMove={movePointer}
          onPointerUp={(event) => finish(event, true)}
          onPointerCancel={(event) => finish(event, false)}
          onLostPointerCapture={(event) => finish(event, false)}
        >
          Resize
        </button>
        <Button
          size="sm"
          disabled={replace.isPending || remove.isPending}
          aria-label={`Remove ${referenceLabel(pin.reference)} from canvas`}
          onMouseDown={(event) => {
            // WebKit blurs a focused pin before click, dropping it behind overlapping pins.
            if (event.button !== 0 || !selected) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
          }}
          onClick={() =>
            remove.mutate({ expectedRevision: board.revision, pinId: pin.id })
          }
        >
          Remove
        </Button>
      </footer>
      <BoardMutationError error={replace.error || remove.error} />
    </article>
  );
}

export function OrderedPin({
  board,
  pin,
  resolution,
}: {
  board: SpatialBoard;
  pin: SpatialBoardPin;
  resolution?: SpatialBoardResolvedPin;
}) {
  const remove = useRemoveSpatialBoardPinMutation();
  return (
    <li className="spatial-board__ordered-pin">
      <div className="spatial-board__ordered-content">
        <PinResolution resolution={resolution} reference={pin.reference} />
      </div>
      <Button
        size="sm"
        pending={remove.isPending}
        aria-label={`Remove ${referenceLabel(pin.reference)} from ordered list`}
        onClick={() =>
          remove.mutate({ expectedRevision: board.revision, pinId: pin.id })
        }
      >
        Remove
      </Button>
      <BoardMutationError error={remove.error} />
    </li>
  );
}
