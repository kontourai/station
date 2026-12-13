import type { MobileDeviceSummary } from '@kontourai/station-contracts/mobile-device';
import type { ReactNode } from 'react';
import './DeviceThumbnail.css';

// Inventory never captures a device screen, even when a device is shared.
export function DeviceThumbnail({
  device,
  children,
}: {
  device: Pick<MobileDeviceSummary, 'platform' | 'name'>;
  children: ReactNode;
}) {
  const ios = device.platform === 'ios';
  return (
    <div className="device-thumbnail">
      <svg
        aria-hidden="true"
        focusable="false"
        width="26"
        height="46"
        viewBox="0 0 26 46"
        fill={ios ? 'var(--k-focus)' : 'var(--k-action)'}
      >
        <rect
          x="1"
          y="1"
          width="24"
          height="44"
          rx={ios ? 6 : 4}
          opacity=".18"
        />
        {ios ? (
          <>
            <path d="M1 23C12 22 16 9 25 10v30H1Z" opacity=".42" />
            <path d="M1 30Q19 31 25 16v23q0 6-6 6H7q-6 0-6-6Z" />
            <rect
              x="9"
              y="4"
              width="8"
              height="2.5"
              rx="1.25"
              fill="currentColor"
            />
          </>
        ) : (
          <>
            <path d="M1 8 25 32v9H1Z" opacity=".5" />
            <path d="M1 36 25 12v29q0 4-4 4H5q-4 0-4-4Z" />
            <circle cx="13" cy="5" r="1.4" fill="currentColor" />
          </>
        )}
        <rect
          x="1"
          y="1"
          width="24"
          height="44"
          rx={ios ? 6 : 4}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path
          d="M10 41h6"
          stroke="var(--k-bg)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
      <div>
        <strong>
          {device.name.replace(/^station_lab_([a-f0-9]{12,32})$/, 'Lab $1')}
        </strong>
        <div className="device-thumbnail__detail">{children}</div>
      </div>
    </div>
  );
}
