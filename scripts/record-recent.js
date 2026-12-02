// Appends the current lot counts to a small JSON file of recent snapshots (last hour).
// Run by the "Record snapshot" GitHub Action; the Pages site reads the file to work out trends.
//   node scripts/record-recent.js path/to/recent.json
import { readFile, writeFile } from 'node:fs/promises';
import { AVAILABILITY_URL, getJson, parseAvailability } from '../src/feed.js';

const KEEP_MS = 60 * 60000;
const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/record-recent.js <recent.json>');
  process.exit(2);
}

let snapshots = [];
try {
  const existing = JSON.parse(await readFile(file, 'utf8'));
  if (Array.isArray(existing.snapshots)) snapshots = existing.snapshots;
} catch {
  // First run or unreadable file: start fresh.
}

const now = Date.now();
const { rows } = parseAvailability(await getJson(AVAILABILITY_URL));
const lots = {};
for (const r of rows) lots[r.carparkNo] = r.lots;

snapshots = [...snapshots.filter((s) => now - s.ts <= KEEP_MS), { ts: now, lots }];
await writeFile(file, JSON.stringify({ snapshots }));
console.log(`Recorded ${rows.length} carparks; ${snapshots.length} snapshots kept.`);
