import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';

// The controls own the layout and keyboard order. Draw only the lines,
// including after the columns wrap or a name grows to several lines.
export function FleetGraphCanvas({ children }: { children: ReactNode }) {
  const dots = useId();
  const svg = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const canvas = svg.current;
    const root = canvas?.parentElement;
    if (!canvas || !root || typeof ResizeObserver === 'undefined') return;
    const anchors = root.querySelectorAll<HTMLElement>('[data-anchor]');
    const draw = () => {
      const origin = canvas.getBoundingClientRect();
      const point = (node: Element) => {
        const box = node.getBoundingClientRect();
        return {
          x: box.left - origin.left + box.width / 2,
          y: box.top - origin.top + box.height / 2,
          right: box.right - origin.left,
          top: box.top - origin.top,
        };
      };
      const device = point(anchors[0]);
      const sender = point(root.querySelector('[data-anchor="host"]')!);
      const lines: Record<string, string> = { saved: '', active: '', task: '' };
      for (const row of root.querySelectorAll('[data-machine]')) {
        const host = point(row.querySelector('[data-anchor="host"]')!);
        for (const chip of row.querySelectorAll<HTMLElement>('[data-route]')) {
          const route = point(chip);
          const bend = (device.right + route.x) / 2;
          const start =
            device.right < route.x
              ? `M${device.x} ${device.y} C${bend} ${device.y} ${bend} ${route.y} ${route.x} ${route.y}`
              : `M${device.x} ${device.y} H24 Q10 ${device.y} 10 ${device.y + 14} V${route.y - 14} Q10 ${route.y} 24 ${route.y} H${route.x}`;
          const end = (route.x + host.x) / 2;
          lines[chip.dataset.route!] +=
            `${start} C${end} ${route.y} ${end} ${host.y} ${host.x} ${host.y}`;
        }
        const link = row.querySelector('[data-anchor="link"]');
        if (link) {
          const label = point(link);
          const rail = origin.width - 8;
          lines.task += `M${sender.x} ${sender.y} H${rail - 10} q10 0 10 10 V${label.y - 10} q0 10 -10 10 H${label.x} V${host.top - 3} m-4 -4 l4 4 4 -4`;
        }
      }
      for (const path of canvas.querySelectorAll('path')) {
        path.setAttribute('d', lines[path.dataset.line!]);
      }
    };
    const resize = new ResizeObserver(draw);
    resize.observe(root);
    for (const anchor of anchors) resize.observe(anchor);
    draw();
    return () => resize.disconnect();
  });
  return (
    <div className="fleet-graph__canvas">
      <svg className="fleet-wires" aria-hidden="true" ref={svg}>
        <defs>
          <pattern
            id={dots}
            width="16"
            height="16"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="8" cy="8" r="1" fill="var(--k-line)" stroke="none" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${dots})`} stroke="none" />
        {['saved', 'active', 'task'].map((kind) => (
          <path key={kind} data-line={kind} />
        ))}
      </svg>
      {children}
    </div>
  );
}
