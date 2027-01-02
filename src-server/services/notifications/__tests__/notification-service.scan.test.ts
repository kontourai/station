import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';

// The whole-tree scan split from notification-service.test.ts so it runs in
// the repo-scans lane (#2176): a new sender anywhere in src-server has no
// import edge to this suite.
vi.mock('../../../telemetry/metrics.js', () => ({
  notificationOps: { add: vi.fn() },
}));

const { INTERNAL_NOTIFICATION_SOURCES } = await import(
  '../notification-service.js'
);

/** `NAME = 'text'` and `NAME = OTHER_NAME`, by name. */
function constantsIn(text: string): Map<string, string> {
  return new Map(
    [
      ...text.matchAll(
        /\bconst ([A-Z][A-Z0-9_]*)(?:: string)? =\s*(?:'([^']+)'|([A-Z][A-Z0-9_]*))/g,
      ),
    ].map(([, name, literal, other]) => [name!, literal ?? other!]),
  );
}

describe('NotificationService cross-source dedupe (#2597)', () => {
  test('INTERNAL_NOTIFICATION_SOURCES is exactly what Station itself sends under', () => {
    const root = join(process.cwd(), 'src-server');
    const contracts = join(process.cwd(), 'packages/contracts/src');
    const read = (folder: string) =>
      readdirSync(folder, { recursive: true })
        .map((entry) => String(entry).replaceAll('\\', '/'))
        .filter((file) => file.endsWith('.ts') && !file.includes('__'))
        .map((file) => ({
          file,
          text: readFileSync(join(folder, file), 'utf8'),
        }));
    const published = new Map(
      read(contracts).flatMap(({ text }) => [...constantsIn(text)]),
    );
    const found = new Map<string, string>();
    for (const { file, text } of read(root)) {
      // Its own calls pass a provider's id on, or a request's fixed source.
      if (file === 'services/notifications/notification-service.ts') continue;
      const constants = constantsIn(text);
      const sources = [
        // `scheduleEnveloped` is only a notification's, whatever the service
        // is called there; `schedule` is also a job's or a timer's.
        ...text.matchAll(/\.scheduleEnveloped\(\s*([^,\s)]+)/g),
        ...text.matchAll(/notif\w*!?\??\.schedule\(\s*([^,\s)]+)/gi),
        // A built-in provider's records carry its id.
        ...(/implements\s+INotificationProvider\b/.test(text)
          ? text.matchAll(/\breadonly id(?:: string)? = ([^;\s]+);/g)
          : []),
      ];
      for (const [, argument] of sources) {
        let value = argument!;
        for (let step = 0; step < 3 && !value.startsWith("'"); step++) {
          const next = constants.get(value) ?? published.get(value);
          if (!next) break;
          value = /^[A-Z][A-Z0-9_]*$/.test(next) ? next : `'${next}'`;
        }
        found.set(
          /^'([^']+)'$/.exec(value)?.[1] ?? `<unresolved ${argument}>`,
          file,
        );
      }
    }
    // Both ways: every sender is listed, and every name listed still sends.
    expect(
      [...found].filter(
        ([source]) => !INTERNAL_NOTIFICATION_SOURCES.has(source),
      ),
    ).toEqual([]);
    expect(
      [...INTERNAL_NOTIFICATION_SOURCES].filter((source) => !found.has(source)),
    ).toEqual([]);
  });
});
