import { useEffect, useRef } from 'react';
import { QR_COLOR, QR_ERROR_CORRECTION, QR_MARGIN } from './qr-render-options';

export interface QRDisplayProps {
  url: string;
  size?: number;
  label?: string;
}

/**
 * Renders a QR code canvas for the supplied value. The historical `url` prop
 * name remains for compatibility; pairing callers pass an opaque offer payload.
 * Uses the `qrcode` npm package (dynamically imported to keep bundle lazy).
 */
export function QRDisplay({ url, size = 160, label }: QRDisplayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!canvasRef.current || !url) return;
    const canvas = canvasRef.current;
    let cancelled = false;

    // Dynamic import so bundlers can tree-shake if unused
    import('qrcode').then((QRCode) => {
      if (cancelled) return;
      // Drawn in the screen's own pixels, so the edges stay sharp.
      const density = Math.max(1, Math.ceil(window.devicePixelRatio || 1));
      QRCode.toCanvas(canvas, url, {
        width: size * density,
        margin: QR_MARGIN,
        color: QR_COLOR,
        errorCorrectionLevel: QR_ERROR_CORRECTION,
      })
        .then(() => {
          canvas.style.width = `${size}px`;
          canvas.style.height = `${size}px`;
        })
        .catch(() => {
          // Ignore render errors
        });
    });
    return () => {
      cancelled = true;
    };
  }, [url, size]);

  return (
    <div
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <canvas
        ref={canvasRef}
        width={size}
        height={size}
        style={{ borderRadius: 8, display: 'block' }}
      />
      {label && (
        <span
          style={{
            fontSize: 11,
            color: 'var(--text-secondary, #999)',
            maxWidth: size,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {label}
        </span>
      )}
    </div>
  );
}
