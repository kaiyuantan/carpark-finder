import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// Resolved from the project root so data lands in the same place whatever the working directory is.
export const DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));
export const DEFAULT_DB_PATH = join(DATA_DIR, 'carparks.db');
export const DEFAULT_CARPARKS_CACHE = join(DATA_DIR, 'carparks.json');
