/** Home's three charts, in their order on the page. */
export const HOME_CHARTS = ['tokens', 'tasks', 'automations'] as const;
export type HomeChart = (typeof HOME_CHARTS)[number];

/** What Home's cards held last time. */
export interface HomeCardSizes {
  /** The charts with figures. */
  charts: readonly HomeChart[];
  /** The rows of Needs you; one past three stands for its Show all. */
  needs: number;
}

const key = (apiBase: string) => `station.home-card-sizes.v1:${apiBase}`;

/**
 * What the cards held last time, on this device and for this Station, so the
 * first paint gives each the height it will need and an empty one a single
 * row. Only a guess at a size, and it says nothing about the work, so it does
 * not wait for the Station to say who is asking. With no record, or one that
 * cannot be read, every card starts short.
 */
export function readCardSizes(apiBase: string | undefined): HomeCardSizes {
  let kept: { charts?: unknown; needs?: unknown } | null = null;
  try {
    kept = JSON.parse(localStorage.getItem(key(apiBase ?? '')) ?? 'null');
  } catch {
    // Start short.
  }
  const { charts, needs } = kept ?? {};
  return {
    charts: HOME_CHARTS.filter(
      (chart) => Array.isArray(charts) && charts.includes(chart),
    ),
    needs: needs === 1 || needs === 2 || needs === 3 || needs === 4 ? needs : 0,
  };
}

export function writeCardSizes(
  apiBase: string | undefined,
  sizes: HomeCardSizes,
): void {
  try {
    localStorage.setItem(key(apiBase ?? ''), JSON.stringify(sizes));
  } catch {
    // The next visit starts short and grows once.
  }
}
