import { assertProductionTarget } from './bootstrap-target.js';
import { demoProducts, demoDescription, demoAssets, demoCatalogLock, demoCatalogOptions, insertDemoProducts, marker as previousMarker } from './demo-catalog-bootstrap.js';

export const showcaseMarker = 'production-demo-catalog-v2';
const photo = key => `/site/images/products/showcase-v2-${key}.webp`;
const make = (key, name, category, photos, rubles, extra = {}) => ({
  slug: `demo-showcase-v2-${key}`, sku: `SHOWCASE-V2-${key.toUpperCase()}`,
  name, category, photos: photos.map(photo), price: rubles * 100,
  metal: 'Золото', color: 'Белый', fineness: 585, stones: 'Бриллианты',
  weight: null, size: null, condition: 'new', collections: ['new','gifts'], ...extra,
});
// All prices, metal, sizes, stones and availability below are illustrative, not verified product attributes.
const solitaire = ['01-solitaire','01-solitaire-detail'];
const pave = ['02-pave-ring','02-pave-ring-detail'];
const chain = ['05-gold-chain'];
const studs = ['04-stud-earrings'];
const used = { condition: 'used', collections: ['history'], conditionDescription: 'Демонстрационный пример изделия с историей. Фактическое состояние не подтверждено.' };
const yellow = { color: 'Жёлтый' };
const exclusive = { collections: ['exclusive'] };
export const showcaseProducts = [
  make('01-solitaire-17', 'Кольцо «Солитер», 17', 'rings', solitaire, 74900, { size: '17', weight: 3.2 }),
  make('02-chain-50', 'Цепь «Золотые звенья», 50 см', 'chains', chain, 68500, { ...yellow, stones: 'Без вставок', size: '50', weight: 8.6 }),
  make('03-pave-18', 'Кольцо «Сияние», 18', 'rings', pave, 129900, { ...exclusive, size: '18', weight: 8.4 }),
  make('04-studs', 'Серьги-пусеты «Классика»', 'earrings', studs, 46900, { weight: 2.4 }),
  make('05-snake', 'Браслет «Серпентин»', 'bracelets', ['07-snake-bracelet'], 99500, { ...exclusive, size: '17', weight: 10.1 }),
  make('06-gold-earrings', 'Серьги «Золотое сияние»', 'earrings', ['08-gold-earrings'], 58900, { ...yellow, weight: 4.7 }),
  make('07-five-stone-16', 'Кольцо «Пять звёзд», 16', 'rings', ['03-five-stone-ring'], 82500, { size: '16', weight: 3.8 }),
  make('08-tennis', 'Браслет «Три линии»', 'bracelets', ['06-tennis-bracelet'], 149900, { ...exclusive, size: '18', weight: 12.5 }),
  make('09-solitaire-18', 'Кольцо «Солитер», 18', 'rings', solitaire, 62500, { ...used, size: '18', weight: 3.3 }),
  make('10-chain-55', 'Цепь «Золотые звенья», 55 см', 'chains', chain, 74900, { ...yellow, ...used, stones: 'Без вставок', size: '55', weight: 9.4 }),
  make('11-pave-17', 'Кольцо «Сияние», 17', 'rings', pave, 112900, { ...used, size: '17', weight: 8.1 }),
  make('12-studs-mini', 'Серьги-пусеты «Классика Mini»', 'earrings', studs, 34900, { weight: 1.8 }),
];

const itemHistory = { prices:true, documents:true, cartLines:true, reservations:true, transfers:true, fittings:true, consultations:true, orderItems:true };
const productHistory = { favorites:true, orderItems:true };
const any = counts => Object.values(counts).some(n => n > 0);
const targetRows = (tx, definitions) => tx.product.findMany({
  where: { slug: { in: definitions.map(p => p.slug) } },
  include: { _count: { select: productHistory }, items: { include: { _count: { select: itemHistory }, offlineSale: { select: { id:true } } } } },
});

// Only the exact seeded rows are candidates. Never clear user lists or business history.
async function retire(tx, definitions) {
  const rows = await targetRows(tx, definitions);
  if (rows.length !== definitions.length) throw new Error('DEMO_CHANGED');
  for (const row of rows) {
    const p = definitions.find(d => d.slug === row.slug);
    const item = row.items[0];
    if (!p || row.version !== 1 || row.description !== demoDescription || row.status !== 'PUBLISHED' || row.name !== p.name || row.items.length !== 1 || item.sku !== p.sku || item.version !== 1 || item.status !== 'AT_BRANCH' || item.receivedAt || item.priceKopecks !== BigInt(p.price)) throw new Error('DEMO_CHANGED');
  }
  let deleted = 0, archived = 0;
  for (const row of rows) {
    const item = row.items[0];
    if (any(row._count) || any(item._count) || item.offlineSale) {
      // Product archive removes the card from all public catalog queries. DB triggers
      // still refuse archive if an active fitting/order is present. Keep the item/history.
      await tx.product.update({ where: { id: row.id, version: 1 }, data: { status: 'ARCHIVED', version: { increment: 1 } } });
      archived++;
    } else {
      await tx.itemMedia.deleteMany({ where: { itemId: item.id } });
      await tx.itemStone.deleteMany({ where: { itemId: item.id } });
      await tx.item.delete({ where: { id: item.id, version: 1 } });
      await tx.productMedia.deleteMany({ where: { productId: row.id } });
      await tx.productCollection.deleteMany({ where: { productId: row.id } });
      await tx.product.delete({ where: { id: row.id, version: 1 } });
      deleted++;
    }
  }
  return { deleted, archived };
}

export async function replaceDemoShowcase(db, env) {
  const assets = await demoAssets(showcaseProducts);
  return db.$transaction(async tx => {
    await assertProductionTarget(tx, env);
    await demoCatalogLock(tx);
    const current = await tx.infrastructureMarker.findUnique({ where: { key: showcaseMarker } });
    if (current) return { added: 0, deleted: 0, archived: 0 };
    const previous = await tx.infrastructureMarker.findUnique({ where: { key: previousMarker } });
    let retired = { deleted: 0, archived: 0 };
    if (previous) {
      // Do not mix the replacement with unexpected live stock; leave DB unchanged.
      if (await tx.product.count({ where: { slug: { notIn: demoProducts.map(p => p.slug) }, status: 'PUBLISHED' } })) throw new Error('DEMO_NOT_EMPTY');
      retired = await retire(tx, demoProducts);
      await tx.infrastructureMarker.delete({ where: { key: previousMarker } });
    } else if (await tx.product.count({ where: { status: 'PUBLISHED' } })) throw new Error('DEMO_NOT_EMPTY');
    // Avoid reusing previously archived IDs/slugs or overwriting modified cards.
    if (await tx.product.count({ where: { slug: { in: showcaseProducts.map(p => p.slug) } } })) throw new Error('DEMO_CHANGED');
    await insertDemoProducts(tx, showcaseProducts, assets);
    await tx.infrastructureMarker.create({ data: { key: showcaseMarker } });
    return { added: showcaseProducts.length, ...retired };
  }, demoCatalogOptions);
}

export async function removeDemoShowcase(db, env) {
  return db.$transaction(async tx => {
    await assertProductionTarget(tx, env);
    await demoCatalogLock(tx);
    if (!await tx.infrastructureMarker.findUnique({ where: { key: showcaseMarker } })) return { deleted:0, archived:0 };
    const retired = await retire(tx, showcaseProducts);
    await tx.infrastructureMarker.delete({ where: { key: showcaseMarker } });
    return retired;
  }, demoCatalogOptions);
}
