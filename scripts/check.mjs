import { readdir, readFile, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';

const exclude = new Set(['node_modules', '.git', 'generated', 'uploads', 'coverage', 'test-results', 'playwright-report']);
async function walk(dir) {
  let files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = path.join(dir, entry.name);
    if (entry.isDirectory() && !exclude.has(entry.name)) files.push(...await walk(name));
    else if (entry.isFile() && /\.(?:js|mjs|cjs)$/.test(name) && (await stat(name)).size) files.push(name);
  }
  return files;
}
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
assert.equal(lock.name, pkg.name);
assert.equal(lock.version, pkg.version);
assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies);
for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
  assert.equal(lock.packages[`node_modules/${name}`].version, version);
}
const files = await walk('.');
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(1);
}
console.log(`Проверено JS/MJS/CJS файлов: ${files.length}. Прямые зависимости и lock-файл согласованы.`);
