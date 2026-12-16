import {
  addUtcDays,
  utcDay,
} from '../../../packages/telemetry-broker/src/lite-core.ts';
import type { ReceiverStorage } from './receiver.ts';

const packageName = '@kontourai/station-cli';
const github = 'https://api.github.com/repos/kontourai/station';
const installers = {
  'station-nightly-macos-aarch64.dmg': 'macOS',
  'station-nightly-windows-x86_64-setup.exe': 'Windows',
};
async function read(url: string) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Station-distribution-snapshots' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Distribution source unavailable');
  return response.json();
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Invalid distribution count');
  return value;
}
export class DownloadHistory {
  constructor(private readonly storage: ReceiverStorage) {
    storage.sql
      .exec(
        'CREATE TABLE IF NOT EXISTS distribution_history(day TEXT PRIMARY KEY, cliDay TEXT, cli INTEGER, assets TEXT)',
      )
      .toArray();
  }
  async capture(now: number) {
    const today = utcDay(now);
    const sql = this.storage.sql;
    if (
      sql
        .exec('SELECT 1 FROM distribution_history WHERE day=?', today)
        .toArray().length
    )
      return;
    const yesterday = addUtcDays(today, -1);
    const cli = await read(
      `https://api.npmjs.org/downloads/point/${yesterday}/${packageName}`,
    );
    if (
      cli.package !== packageName ||
      cli.start !== yesterday ||
      cli.end !== yesterday
    )
      throw new Error('Invalid CLI window');
    const release = await read(`${github}/releases/tags/nightly-desktop`);
    if (release.tag_name !== 'nightly-desktop' || release.draft !== false)
      throw new Error('Invalid release');
    const id = count(release.id);
    const assets: { platform: string; id: number; downloads: number }[] = [];
    for (let page = 1; page <= 10; page++) {
      const list = await read(
        `${github}/releases/${id}/assets?per_page=100&page=${page}`,
      );
      if (!Array.isArray(list)) throw new Error('Invalid asset page');
      for (const item of list) {
        if (!Object.hasOwn(installers, item.name)) continue;
        const platform = installers[item.name as keyof typeof installers];
        if (assets.some((a) => a.platform === platform))
          throw new Error('Ambiguous rolling asset');
        assets.push({
          platform,
          id: count(item.id),
          downloads: count(item.download_count),
        });
      }
      if (list.length < 100) break;
      if (page === 10) throw new Error('Incomplete release');
    }
    if (assets.length !== Object.keys(installers).length)
      throw new Error('Missing rolling asset');
    this.storage.transactionSync(() => {
      sql
        .exec(
          'INSERT OR IGNORE INTO distribution_history VALUES (?,?,?,?)',
          today,
          yesterday,
          count(cli.downloads),
          JSON.stringify(assets),
        )
        .toArray();
      sql
        .exec(
          'DELETE FROM distribution_history WHERE day<?',
          addUtcDays(today, -89),
        )
        .toArray();
    });
  }
  history() {
    return this.storage.sql
      .exec(
        'SELECT day,cliDay,cli,assets FROM distribution_history ORDER BY day',
      )
      .toArray()
      .map((r) => ({
        day: r.day,
        cliDay: r.cliDay,
        cli: r.cli,
        assets: JSON.parse(String(r.assets)),
      }));
  }
}
