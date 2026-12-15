import { createHash } from 'node:crypto';
import {
  INSTALLATION_POPULATIONS,
  validInstallationReport,
} from '../../../packages/contracts/src/installation-analytics.ts';
import {
  addUtcDays,
  utcDay,
} from '../../../packages/telemetry-broker/src/lite-core.ts';
import type { ReceiverStorage } from './receiver.ts';

export class InstallationStore {
  constructor(private readonly storage: ReceiverStorage) {
    this.query(`CREATE TABLE IF NOT EXISTS installation_days(
      code TEXT NOT NULL, day TEXT NOT NULL, event TEXT UNIQUE NOT NULL,
      population TEXT NOT NULL, enrollment INTEGER NOT NULL, channel TEXT NOT NULL,
      platform TEXT NOT NULL, version TEXT NOT NULL, completed INTEGER NOT NULL,
      failed INTEGER NOT NULL, aborted INTEGER NOT NULL, PRIMARY KEY(code,day))`);
    this.query(
      'CREATE INDEX IF NOT EXISTS installation_days_day ON installation_days(day)',
    );
    this.query(
      'CREATE TABLE IF NOT EXISTS installation_erased(code TEXT PRIMARY KEY, day TEXT NOT NULL)',
    );
  }
  private query(sql: string, ...args: (string | number)[]) {
    return this.storage.sql.exec(sql, ...args).toArray();
  }
  prune(today: string) {
    this.query(
      'DELETE FROM installation_days WHERE day < ?',
      addUtcDays(today, -89),
    );
    this.query(
      'DELETE FROM installation_erased WHERE day < ?',
      addUtcDays(today, -7),
    );
  }
  erase(secret: unknown, now: number) {
    if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret))
      return Response.json({ error: 'invalid_secret' }, { status: 400 });
    const code = createHash('sha256').update(secret).digest('hex');
    return this.storage.transactionSync(() => {
      // Even a first delivery can still be in flight when deletion wins the race.
      const removed = this.query(
        'DELETE FROM installation_days WHERE code=? RETURNING day',
        code,
      );
      if (
        !removed.length &&
        Number(
          this.query('SELECT count(*) AS n FROM installation_erased')[0].n,
        ) >= 100000
      )
        return Response.json({ error: 'storage_limit' }, { status: 507 });
      this.query(
        'INSERT OR REPLACE INTO installation_erased VALUES (?,?)',
        code,
        utcDay(now),
      );
      return Response.json({ erased: true });
    });
  }
  receive(body: unknown, now: number, maxBytes: number, maxRows: number) {
    if (!validInstallationReport(body, now))
      return Response.json(
        { error: 'invalid_installation_report' },
        { status: 400 },
      );
    const {
      code,
      day,
      eventId,
      population,
      enrollment,
      channel,
      platform,
      version,
      completed,
      failed,
      aborted,
    } = body;
    const values = [
      code,
      day,
      eventId,
      population,
      Number(enrollment),
      channel,
      platform,
      version,
      completed,
      failed,
      aborted,
    ];
    return this.storage.transactionSync(() => {
      if (
        this.query('SELECT 1 FROM installation_erased WHERE code=?', code)
          .length
      )
        return Response.json({ error: 'erased' }, { status: 410 });
      const prior = this.query(
        'SELECT * FROM installation_days WHERE event=? OR (code=? AND day=?)',
        eventId,
        code,
        day,
      );
      if (prior.length) {
        if (
          prior.length !== 1 ||
          ![
            'code',
            'day',
            'event',
            'population',
            'enrollment',
            'channel',
            'platform',
            'version',
            'completed',
            'failed',
            'aborted',
          ].every((key, i) => prior[0][key] === values[i])
        )
          return Response.json({ error: 'conflict' }, { status: 409 });
      } else {
        if (
          this.storage.sql.databaseSize >= maxBytes ||
          Number(
            this.query('SELECT count(*) AS n FROM installation_days')[0].n,
          ) >= maxRows
        )
          return Response.json({ error: 'storage_limit' }, { status: 507 });
        if (
          this.query(
            'SELECT 1 FROM installation_days WHERE code=? AND (population<>? OR (enrollment=1 AND ?=1)) LIMIT 1',
            code,
            population,
            Number(enrollment),
          ).length
        )
          return Response.json({ error: 'conflict' }, { status: 409 });
        this.query(
          'INSERT INTO installation_days VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          ...values,
        );
      }
      return Response.json({ accepted: eventId }, { status: 202 });
    });
  }
  summary(now: number) {
    const today = utcDay(now);
    const from = addUtcDays(today, -89);
    const through = addUtcDays(today, -8);
    const weeklyStart = addUtcDays(today, -7);
    const daily = this.query(
      `SELECT day,population,count(*) reports,sum(enrollment) enrollments,
      sum(completed>0) active,sum(completed) completed,sum(failed) failed,sum(aborted) aborted
      FROM installation_days WHERE day>=? AND day<? GROUP BY day,population ORDER BY day`,
      from,
      today,
    );
    const weeklyRetention: { population: string; offset: number }[] = [];
    const cohorts = INSTALLATION_POPULATIONS.map((population) => {
      const [overview] = this.query(
        `SELECT count(*) enrolled,coalesce(sum(EXISTS(
        SELECT 1 FROM installation_days a WHERE a.code=e.code AND a.day>=e.day AND a.day<? AND a.completed>0)),0) activated
        FROM installation_days e WHERE e.population=? AND e.enrollment=1 AND e.day>=? AND e.day<?`,
        today,
        population,
        from,
        today,
      );
      const [week] = this.query(
        `SELECT count(*) active,coalesce(sum(days>=2),0) AS "returning" FROM
        (SELECT code,count(*) days FROM installation_days WHERE population=? AND day>=? AND day<? AND completed>0 GROUP BY code)`,
        population,
        weeklyStart,
        today,
      );
      const retention = [1, 7, 30].map((offset) => {
        // The last enrollment day eligible for this exact-day return must
        // leave the full delivery window after the target day.
        const eligibleThrough = addUtcDays(through, -offset);
        const weeks = this.query(
          `SELECT date(e.day,'-6 days','weekday 1') AS week,
             count(*) AS enrolled,
             sum(e.day<=?) AS eligible,
             sum(CASE WHEN e.day<=? AND a.completed>0 THEN 1 ELSE 0 END) AS returned
           FROM installation_days e
           LEFT JOIN installation_days a ON a.code=e.code AND a.day=date(e.day,?)
           WHERE e.population=? AND e.enrollment=1 AND e.day>=? AND e.day<?
           GROUP BY week ORDER BY week`,
          eligibleThrough,
          eligibleThrough,
          `+${offset} days`,
          population,
          from,
          today,
        );
        weeklyRetention.push(
          ...weeks.map((row) => ({ population, offset, ...row })),
        );
        return {
          offset,
          eligible: weeks.reduce((sum, row) => sum + Number(row.eligible), 0),
          returned: weeks.reduce((sum, row) => sum + Number(row.returned), 0),
        };
      });
      return { population, ...overview, ...week, retention };
    });
    // Bound the export even if senders report many distinct versions. Never
    // silently treat an omitted combination as a zero in a version trend.
    const versions = this.query(
      `SELECT population,day,version,count(*) AS reports,sum(completed>0) AS active
       FROM installation_days WHERE day>=? AND day<? GROUP BY population,day,version
       ORDER BY day DESC,population,version LIMIT 4097`,
      from,
      today,
    );
    const adoption = this.query(
      `SELECT population,version,channel,platform,count(*) reports FROM installation_days
      WHERE day>=? AND day<? GROUP BY population,version,channel,platform ORDER BY reports DESC LIMIT 201`,
      weeklyStart,
      today,
    );
    return {
      from,
      today,
      through,
      daily,
      cohorts,
      weeklyRetention,
      versions: versions.slice(0, 4096),
      versionsTruncated: versions.length > 4096,
      adoption: adoption.slice(0, 200),
      truncated: adoption.length > 200,
    };
  }
}
