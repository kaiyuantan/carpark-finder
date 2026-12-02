import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

function jsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return jsFiles(join(dir, e.name));
    return e.name.endsWith('.js') ? [join(dir, e.name)] : [];
  });
}

test('static site build is self-contained and switched to browser-side data', () => {
  execFileSync(process.execPath, [join(root, 'scripts', 'build-pages.js')], { stdio: 'pipe' });
  const missing = [];
  for (const file of jsFiles(dist)) {
    const code = readFileSync(file, 'utf8');
    for (const m of code.matchAll(/(?:from|import\()\s*['"](\.[^'"]+)['"]/g)) {
      if (!existsSync(resolve(dirname(file), m[1]))) missing.push(`${file} -> ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []); // A module imported by the page but not copied would 404 in production.
  assert.match(readFileSync(join(dist, 'config.js'), 'utf8'), /STATIC = true/);
  assert.match(readFileSync(join(dist, 'index.html'), 'utf8'), /Content-Security-Policy/);
});
