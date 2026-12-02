import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_DB_PATH } from './paths.js';

const SGT_OFFSET = '+8 hours';
const HISTORY_DAYS = 14;
const RETENTION_DAYS = HISTORY_DAYS + 1;

export function openDb(path = DEFAULT_DB_PATH) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // WAL lets the server read while a separate recorder process writes; the timeout waits out brief locks.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS snapshots (
      carpark_no TEXT NOT NULL,
      ts INTEGER NOT NULL,
      lots INTEGER NOT NULL,
      total INTEGER NOT NULL,
      PRIMARY KEY (carpark_no, ts)
    ) WITHOUT ROWID;
  `);

  const insert = db.prepare('INSERT OR IGNORE INTO snapshots (carpark_no, ts, lots, total) VALUES (?, ?, ?, ?)');
  const recent = db.prepare('SELECT ts, lots FROM snapshots WHERE carpark_no = ? AND ts >= ? ORDER BY ts');
  // Mean lots at the same Singapore weekday and hour over the last two weeks, excluding the last hour.
  const history = db.prepare(`
    SELECT COUNT(*) AS n,
           COUNT(DISTINCT strftime('%Y-%m-%d', ts / 1000, 'unixepoch', '${SGT_OFFSET}')) AS days,
           AVG(lots) AS avg_lots
    FROM snapshots
    WHERE carpark_no = ?
      AND ts >= ? AND ts < ?
      AND strftime('%w', ts / 1000, 'unixepoch', '${SGT_OFFSET}') = strftime('%w', ? / 1000, 'unixepoch', '${SGT_OFFSET}')
      AND strftime('%H', ts / 1000, 'unixepoch', '${SGT_OFFSET}') = strftime('%H', ? / 1000, 'unixepoch', '${SGT_OFFSET}')
  `);
  const prune = db.prepare('DELETE FROM snapshots WHERE ts < ?');
  const count = db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS first_ts, MAX(ts) AS last_ts FROM snapshots');

  return {
    insertMany(rows, ts) {
      db.exec('BEGIN');
      try {
        for (const r of rows) insert.run(r.carparkNo, ts, r.lots, r.total);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return rows.length;
    },
    recent(carparkNo, sinceMs) {
      return recent.all(carparkNo, sinceMs).map((r) => ({ ts: r.ts, lots: r.lots }));
    },
    /** History for the weekday and hour of `targetMs` (defaults to now), from the last two weeks. */
    history(carparkNo, nowMs, targetMs = nowMs) {
      const from = nowMs - HISTORY_DAYS * 86400000;
      const row = history.get(carparkNo, from, nowMs - 3600000, targetMs, targetMs);
      return { samples: row.n, days: row.days, avg: row.n > 0 ? row.avg_lots : null };
    },
    /** Deletes snapshots older than the retention window. Returns the number removed. */
    prune(nowMs) {
      return Number(prune.run(nowMs - RETENTION_DAYS * 86400000).changes);
    },
    stats() {
      const row = count.get();
      return { snapshots: row.n, firstTs: row.first_ts, lastTs: row.last_ts };
    },
    close() {
      db.close();
    },
  };
}
