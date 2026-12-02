import { pathToFileURL } from 'node:url';
import { openDb } from './db.js';
import { fetchAvailability } from './hdb.js';

export const DEFAULT_INTERVAL_MIN = 15;

export async function recordOnce(db, log = console) {
  const snapshot = await fetchAvailability({ force: true });
  const ts = Date.now();
  const n = db.insertMany(snapshot.rows, ts);
  const pruned = db.prune(ts);
  log.log(`[recorder] ${new Date(ts).toISOString()} stored ${n} carparks${pruned ? `, pruned ${pruned} old rows` : ''}`);
  return n;
}

/** Records immediately, then every `intervalMin` minutes. Failures are logged and retried next tick. */
export function startRecorder(db, intervalMin = DEFAULT_INTERVAL_MIN, log = console) {
  const tick = () => recordOnce(db, log).catch((err) => log.error(`[recorder] failed: ${err.message}`));
  tick();
  const timer = setInterval(tick, intervalMin * 60000);
  timer.unref();
  return () => clearInterval(timer);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const intervalMin = Number(process.env.RECORD_INTERVAL_MIN) || DEFAULT_INTERVAL_MIN;
  const db = openDb(process.env.DB_PATH || undefined);
  console.log(`[recorder] polling every ${intervalMin} minutes (Ctrl+C to stop)`);
  startRecorder(db, intervalMin);
  // Keep the process alive: the interval is unref'd so servers can exit cleanly.
  setInterval(() => {}, 1 << 30);
}
