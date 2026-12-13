import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { previewProducts } from './catalog-preview.service.js';

export const marker = 'production-demo-catalog-v1';
const fallbackPrices = { 'classic-watch': 25000, diamond: 95000, 'new-pendant': 24500, 'new-solitaire': 78000, 'paired-rings': 59000, 'drop-earrings': 85000, 'tennis-bracelet': 125000, solitaire: 99000, 'clover-pendant': 29000 };
const branchCodes = ['abakan-piryatinskaya','abakan-chertygasheva','abakan-nekrasova','abakan-torgovaya'];
export const demoDescription = 'Демонстрационное изделие. Фото, цена, характеристики и наличие приведены для примера; не является предложением о продаже.';
export const demoProducts = previewProducts.map(p => ({
  ...p, slug: 'demo-showcase-' + p.slug, sku: 'SHOWCASE-' + p.slug.toUpperCase(),
  price: p.price ?? fallbackPrices[p.slug] * 100,
}));
export async function demoAssets(products = demoProducts) {
  const keys = [...new Set(products.flatMap(p => p.photos))];
  return new Map(await Promise.all(keys.map(async path => {
    if (!/^\/site\/images\/products\/[a-z0-9-]+\.webp$/.test(path)) throw new Error('DEMO_ASSET');
    const objectKey = path.slice(1);
    const file = await readFile(new URL('../' + objectKey, import.meta.url));
    if (!file.length) throw new Error('DEMO_ASSET');
    return [path, { objectKey, sizeBytes: BigInt(file.length), checksum: createHash('sha256').update(file).digest('hex'), mimeType: 'image/webp', access: 'PUBLIC', storageKind: 'STATIC', state: 'READY' }];
  })));
}
export const demoCatalogLock = tx => tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('umarket:production-demo-catalog-v1', 601))`;
export const demoCatalogOptions = { isolationLevel: 'Serializable', timeout: 60000 };
export async function insertDemoProducts(tx, products, assets) {
  const branches = await tx.branch.findMany({ where: { code: { in: branchCodes }, active: true } });
  if (branches.length !== branchCodes.length) throw new Error('DEMO_BRANCHES');
  const categories = await tx.category.findMany({ where: { status: 'PUBLISHED' } });
  const collections = await tx.collection.findMany({ where: { status: 'PUBLISHED' } });
  const categoryIds = new Map(categories.map(x => [x.slug, x.id]));
  const collectionIds = new Map(collections.map(x => [x.slug, x.id]));
  for (const [i, p] of products.entries()) {
    const categoryId = categoryIds.get(p.category);
    if (!categoryId || p.collections.some(c => !collectionIds.has(c))) throw new Error('DEMO_DICTIONARIES');
    const product = await tx.product.create({ data: { slug: p.slug, name: p.name, description: demoDescription, status: 'PUBLISHED', categoryId } });
    for (const c of p.collections) await tx.productCollection.create({ data: { productId: product.id, collectionId: collectionIds.get(c) } });
    const item = await tx.item.create({ data: {
      sku: p.sku, productId: product.id, branchId: branches.find(b => b.code === branchCodes[i % branchCodes.length]).id,
      status: 'AT_BRANCH', condition: p.condition === 'used' ? 'USED' : 'NEW', priceKopecks: BigInt(p.price),
      metal: p.metal, color: p.color, fineness: p.fineness ? Number(p.fineness) : null, weightGrams: p.weight,
      sizeValue: p.size, sizeUnit: p.size ? (p.category === 'rings' ? 'мм' : 'см') : null,
      conditionDescription: p.conditionDescription ?? null, defects: p.defects ?? null, completeness: p.completeness ?? null,
      ...(p.stones !== 'Без вставок' && { stones: { create: { kind: p.stones } } }),
    } });
    for (const [position, path] of p.photos.entries()) {
      const data = assets.get(path);
      const asset = await tx.asset.upsert({ where: { objectKey: data.objectKey }, update: {}, create: data });
      if (asset.checksum !== data.checksum || asset.access !== 'PUBLIC' || asset.state !== 'READY' || asset.storageKind !== 'STATIC' || asset.mimeType !== data.mimeType) throw new Error('DEMO_ASSET_CONFLICT');
      const media = { assetId: asset.id, kind: 'photo', position, altText: p.name };
      await tx.productMedia.create({ data: { ...media, productId: product.id } });
      if (p.condition === 'used') await tx.itemMedia.create({ data: { ...media, itemId: item.id } });
    }
  }
}
export async function seedDemoCatalog(db) {
  const assets = await demoAssets();
  return db.$transaction(async tx => {
    await demoCatalogLock(tx);
    if (await tx.infrastructureMarker.findUnique({ where: { key: marker } })) return 0;
    if (await tx.product.count() || await tx.item.count()) throw new Error('DEMO_NOT_EMPTY');
    await insertDemoProducts(tx, demoProducts, assets);
    await tx.infrastructureMarker.create({ data: { key: marker } });
    return demoProducts.length;
  }, demoCatalogOptions);
}
// Remove only the original, untouched demo products. FK restrictions are the final
// backstop for any cart, favorite, reservation, sale, order, fitting or transfer.
// Never delete assets, dictionaries, or any business history.
export async function removeDemoCatalog(db) {
  return db.$transaction(async tx => {
    await demoCatalogLock(tx);
    if (!await tx.infrastructureMarker.findUnique({ where: { key: marker } })) return 0;
    const products = await tx.product.findMany({ where: { slug: { in: demoProducts.map(p => p.slug) } }, include: { items: true } });
    if (products.length !== demoProducts.length) throw new Error('DEMO_CHANGED');
    for (const product of products) {
      const p = demoProducts.find(p => p.slug === product.slug);
      const item = product.items[0];
      if (product.version !== 1 || product.description !== demoDescription || product.status !== 'PUBLISHED' || product.name !== p.name || product.items.length !== 1 || item.sku !== p.sku || item.version !== 1 || item.status !== 'AT_BRANCH' || item.receivedAt || item.priceKopecks !== BigInt(p.price)) throw new Error('DEMO_CHANGED');
      // Restrict/rollback if any other relations exist. No history is removed.
      await tx.itemMedia.deleteMany({ where: { itemId: item.id } });
      await tx.itemStone.deleteMany({ where: { itemId: item.id } });
      await tx.item.delete({ where: { id: item.id, version: 1 } });
      await tx.productMedia.deleteMany({ where: { productId: product.id } });
      await tx.productCollection.deleteMany({ where: { productId: product.id } });
      await tx.product.delete({ where: { id: product.id, version: 1 } });
    }
    await tx.infrastructureMarker.delete({ where: { key: marker } });
    return products.length;
  }, demoCatalogOptions);
}
