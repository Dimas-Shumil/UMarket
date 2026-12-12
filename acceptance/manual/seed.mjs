import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { mediaStorage } from '../../lib/media-storage.js';
import { createMediaService } from '../../services/media.service.js';
import { issueSession } from '../../services/account-session.service.js';
import { changeItem } from '../../services/inventory.service.js';
import { createItem, priceItem } from '../../controllers/admin-items.controller.js';
import { security } from '../../config/auth.js';
import { baseData } from '../fixtures/base.mjs';
import { createAccounts } from '../fixtures/accounts.mjs';
import { createCatalogFixtures } from '../fixtures/catalog.mjs';
import { attachFixtureMedia } from '../fixtures/media.mjs';
import { verifyRun } from '../fixtures/verify.mjs';
import { fixtureId, employeeDefinitions, buyerAliases } from '../fixtures/definitions.mjs';
import { qaCredentials } from '../helpers/credentials.mjs';
import { baseline, scenarioDefinitions, version } from './data.mjs';
import { checkedFile, fileHashes, safeDirectory, failure, digest } from './guard.mjs';

const ownerPrefix = 'manual-storage-v1:';
const batchPrefix = 'man-batch-v1:';
const toJson = value => JSON.stringify(value, null, 2) + '\n';

export function pathsFor(base) {
  return { base, uploads: path.join(base, 'uploads'), manifests: path.join(base, 'manifests'),
    ownership: path.join(base, 'ownership.json') };
}

export async function storage(db, paths, key, create = false) {
  await safeDirectory(paths.base, create);
  const rows = await db.infrastructureMarker.findMany({ where: { key: { startsWith: ownerPrefix } } });
  if (!rows.length && create) {
    if ((await readdir(paths.base)).length || await db.asset.count({ where: { storageKind: 'UPLOAD' } })) {
      throw failure('неизвестное непустое хранилище.');
    }
    const marker = ownerPrefix + randomUUID();
    await db.infrastructureMarker.create({ data: { key: marker } });
    await writeFile(paths.ownership, toJson({ marker, version, auth: security(key).digest('manual/storage', marker) }), { flag: 'wx' });
    rows.push({ key: marker });
    await safeDirectory(paths.uploads, true);
    await safeDirectory(paths.manifests, true);
  }
  const owner = JSON.parse(await readFile(await checkedFile(paths.ownership), 'utf8'));
  if (rows.length !== 1 || owner.marker !== rows[0].key || owner.version !== version
    || owner.auth !== security(key).digest('manual/storage', owner.marker)) {
    throw failure('БД, ключ и ручное хранилище не совпадают.');
  }
  await fileHashes(paths.uploads);
  await fileHashes(paths.manifests);
}

async function batches(db) {
  const rows = await db.infrastructureMarker.findMany({ where: { key: { startsWith: batchPrefix } }, orderBy: { createdAt: 'asc' } });
  return rows.map(({ key }) => {
    const match = /^man-batch-v1:(main|retry):([0-9a-f]{32}):(INITIALIZING|FAILED|READY)$/.exec(key);
    if (!match) throw failure('неизвестное состояние партии.');
    const [, type, id, state] = match;
    return { type, id, state, key };
  });
}

async function createDraft(db, env, base, runId, item, guard) {
  await guard();
  const { session } = await issueSession(db, security(env.AUTH_MASTER_KEY), base.ownerId, 'ADMIN');
  const media = createMediaService(db, env);
  try {
    const op = action => fixtureId(runId, item.alias + ':' + action);
    const input = {
      id: item.id, sku: item.sku, productId: item.productId, branchId: base.branchIds[item.branch],
      condition: item.condition, metal: item.metal, color: item.color, fineness: item.fineness,
      weightGrams: item.weightGrams, sizeValue: item.sizeValue, sizeUnit: item.sizeUnit,
      stones: [], defects: null, uin: null, manufacturerSku: null, conditionDescription: null,
      completeness: 'Тестовая упаковка', operationId: op('create'),
    };
    const row = await changeItem(db, session, 'create', item.id, createItem.parse(input), 'manual:' + runId, media.storage);
    const priced = await changeItem(db, session, 'price', item.id, priceItem.parse({
      version: row.version, priceKopecks: item.priceKopecks, reason: 'QA цена для приёмки', operationId: op('price'),
    }), 'manual:' + runId, media.storage);
    await attachFixtureMedia(db, media, session, base.ownerEmployeeId, runId, item, priced, guard);
  } finally { await db.session.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: new Date() } }); }
}

function itemsMap(defs) {
  return Object.fromEntries(defs.items.map(({ alias, id, sku, slug, branch, status, condition, photos, document, priceKopecks }) =>
    [alias, { id, sku, slug, branch, status, condition, photos, document, priceKopecks }]));
}

async function loadBatch(paths, id) {
  return JSON.parse(await readFile(await checkedFile(path.join(paths.manifests, id + '.json')), 'utf8'));
}

export async function verify(db, env, paths, { inspectMedia = true } = {}) {
  const all = await batches(db);
  const main = all.filter(b => b.type === 'main');
  if (main.length !== 1 || main[0].state !== 'READY') throw failure('нет готовой основной партии.');
  const report = [];
  for (const batch of all.filter(b => b.state === 'READY')) {
    const manifest = await loadBatch(paths, batch.id);
    const expected = itemsMap(scenarioDefinitions(batch.id, batch.type === 'retry'));
    if (manifest.id !== batch.id || manifest.type !== batch.type || manifest.version !== version
      || JSON.stringify(manifest.scenarios) !== JSON.stringify(expected)) throw failure('manifest партии повреждён.');
    const allItems = { ...manifest.baseline, ...manifest.scenarios };
    const expectedItems = Object.values(allItems).filter(i => i.id);
    const actual = await db.item.findMany({ where: { id: { in: expectedItems.map(i => i.id) } },
      select: { id: true, sku: true, status: true, branchId: true, priceKopecks: true,
        product: { select: { slug: true } } } });
    const byId = new Map(actual.map(i => [i.id, i]));
    const baselines = batch.type === 'main' ? itemsMap(baseline(manifest.baselineId)) : {};
    if (JSON.stringify(manifest.baseline) !== JSON.stringify(baselines)) throw failure('manifest каталога повреждён.');
    for (const item of expectedItems) {
      const row = byId.get(item.id);
      if (!row || row.sku !== item.sku) throw failure('не подтверждён SKU ' + item.sku + '.');
    }
    if (batch.type === 'main') {
      const users = await db.user.findMany({ where: { email: { in: Object.values(manifest.accounts) } }, select: { email: true } });
      if (users.length !== 13) throw failure('отсутствуют исходные ручные аккаунты.');
    }
    report.push({ batch: batch.id, type: batch.type, items: actual.length,
      draft: actual.filter(x => x.status === 'DRAFT').length });
  }
  if (inspectMedia) {
    const uploads = mediaStorage(env);
    const assets = await db.asset.findMany({ where: { storageKind: 'UPLOAD', state: 'READY' } });
    for (const asset of assets) {
      for (const [variant, meta] of Object.entries(asset.variants ?? {})) {
        const bytes = await readFile(await checkedFile(await uploads.file(asset.id, variant)));
        if (bytes.length !== meta.sizeBytes || digest(bytes) !== meta.checksum) throw failure('повреждено ручное медиа.');
      }
      if (!asset.variants?.large || asset.variants.large.checksum !== asset.checksum) {
        throw failure('отсутствует полный вариант ручного медиа.');
      }
    }
  }
  return { report, incomplete: all.filter(x => x.state !== 'READY').map(x => ({ id: x.id, state: x.state })) };
}

export async function seed(db, env, paths, type, guard) {
  const all = await batches(db);
  if (type === 'main' && all.length) return verify(db, env, paths);
  if (type === 'retry' && !all.some(x => x.type === 'main' && x.state === 'READY')) throw failure('сначала подготовьте основную партию.');
  for (const batch of all.filter(x => x.state === 'INITIALIZING')) {
    await db.infrastructureMarker.update({ where: { key: batch.key }, data: { key: batch.key.replace(/INITIALIZING$/, 'FAILED') } });
  }
  const id = randomBytes(16).toString('hex');
  const prefix = batchPrefix + type + ':' + id + ':';
  await db.infrastructureMarker.create({ data: { key: prefix + 'INITIALIZING' } });
  try {
    let base, protectedData = {}, accounts = {}, baselineId;
    if (type === 'main') {
      base = await baseData(db, { create: true });
      baselineId = randomBytes(16).toString('hex');
      await createAccounts(db, baselineId, base);
      const defs = baseline(baselineId);
      await createCatalogFixtures(db, env, defs, base, guard);
      await verifyRun(db, env, defs, base);
      protectedData = itemsMap(defs);
      accounts = Object.fromEntries([...employeeDefinitions.map(x => x.alias), ...buyerAliases]
        .map(alias => [alias, qaCredentials(baselineId, alias, env.AUTH_MASTER_KEY).email]));
    } else {
      const primary = await loadBatch(paths, all.find(x => x.type === 'main').id);
      base = primary.base;
    }
    const defs = scenarioDefinitions(id, type === 'retry');
    await createCatalogFixtures(db, env, { ...defs, items: defs.items.filter(i => i.status === 'AT_BRANCH') }, base, guard);
    const draft = defs.items.find(i => i.status === 'DRAFT');
    if (draft) await createDraft(db, env, base, id, draft, guard);
    await guard();
    const manifest = { version, type, id, baselineId, base, accounts, baseline: protectedData, scenarios: itemsMap(defs) };
    await writeFile(path.join(paths.manifests, id + '.json'), toJson(manifest), { flag: 'wx' });
    await db.infrastructureMarker.update({ where: { key: prefix + 'INITIALIZING' }, data: { key: prefix + 'READY' } });
  } catch (error) {
    await db.infrastructureMarker.updateMany({ where: { key: prefix + 'INITIALIZING' }, data: { key: prefix + 'FAILED' } }).catch(() => {});
    throw error;
  }
  return verify(db, env, paths);
}

export async function credentials(db, paths, key, alias) {
  const main = (await batches(db)).find(b => b.type === 'main' && b.state === 'READY');
  if (!main) throw failure('нет готовой основной партии.');
  const manifest = await loadBatch(paths, main.id);
  if (!Object.hasOwn(manifest.accounts, alias)) throw failure('неизвестный алиас аккаунта.');
  return qaCredentials(manifest.baselineId, alias, key);
}
