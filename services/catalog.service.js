import { noOpenTransfer } from './transfer-policy.js';
import { noActiveReservation } from './reservation-policy.js';
import { uploadedUrl } from '../config/media.js';
import { comparePrices, selectProducts } from '../site/js/catalog-model.js';

const imageTypes = ['image/webp', 'image/jpeg', 'image/png', 'image/avif', 'image/gif'];
const imageKey = /^(?:\/)?site\/images\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:webp|jpe?g|png|avif|gif)$/i;
const branchSelect = { publicSlug: true, name: true, city: true, address: true };
const media = {
  where: { kind: 'photo', asset: { access: 'PUBLIC', state: 'READY', mimeType: { in: imageTypes } } },
  orderBy: [{ position: 'asc' }, { id: 'asc' }],
  select: { caption: true, altText: true, asset: { select: { id: true, objectKey: true, access: true, mimeType: true, storageKind: true, state: true } } },
};
const productSelect = {
  slug: true, name: true, description: true, manufacturer: true,
  category: { select: { slug: true, name: true, status: true } },
  collections: { where: { collection: { status: 'PUBLISHED' } }, select: { collection: { select: { slug: true } } } },
  media,
};
const itemSelect = {
  id: true, sku: true, condition: true, metal: true, color: true, fineness: true,
  weightGrams: true, sizeValue: true, sizeUnit: true, conditionDescription: true,
  defects: true, completeness: true, priceKopecks: true,
  branch: { select: branchSelect },
  stones: { orderBy: { id: 'asc' }, select: { kind: true, cut: true, color: true, clarity: true, quantity: true, carats: true } },
  media,
};
const readyPublicPhoto = { kind: 'photo', asset: {
  access: 'PUBLIC', state: 'READY', mimeType: { in: imageTypes },
  OR: [
    { storageKind: 'UPLOAD', mimeType: 'image/webp', objectKey: { startsWith: 'media/', endsWith: '/large.webp' } },
    { storageKind: 'STATIC', OR: [
      { objectKey: { startsWith: 'site/images/' } }, { objectKey: { startsWith: '/site/images/' } }
    ] }
  ]
} };
const publicStock = {
  status: 'AT_BRANCH', branch: { active: true }, ...noActiveReservation, ...noOpenTransfer,
  OR: [{ condition: 'NEW' }, { condition: 'USED', media: { some: readyPublicPhoto } }]
};
const branchDto = ({ publicSlug, name, city, address }) => ({ id: publicSlug, name, city, address });

export function publicImagePath(asset, variant = 'medium') {
  if (asset.storageKind === 'UPLOAD') return uploadedUrl(asset, variant);
  return asset.access === 'PUBLIC' && imageTypes.includes(asset.mimeType) && imageKey.test(asset.objectKey) ? '/' + asset.objectKey.replace(/^\//, '') : null;
}
const publishedCategory = { status: 'PUBLISHED' };
export const publishedProduct = { status: 'PUBLISHED', category: publishedCategory };
function project(product, item) {
  const photos = new Map();
  for (const { asset, caption, altText } of [...item.media, ...(item.condition === 'USED' ? [] : product.media)]) {
    const path = publicImagePath(asset);
    if (!path) continue;
    if (!photos.has(path)) photos.set(path, {label:altText ?? caption,large:publicImagePath(asset,'large'),thumb:publicImagePath(asset,'thumb')});
  }
  if (item.condition === 'USED' && !photos.size) return null;
  const stoneKinds = [...new Set(item.stones.map(stone => stone.kind))];
  const price = item.priceKopecks;
  return {
    slug: product.slug, name: product.name, description: product.description, manufacturer: product.manufacturer,
    category: product.category.slug, categoryName: product.category.name,
    collections: product.collections.map(({ collection }) => collection.slug),
    ...(item.id&&{itemId:item.id}), sku: item.sku, item: item.sku, metal: item.metal, color: item.color, fineness: item.fineness,
    size: item.sizeValue?.toString() ?? null, sizeUnit: item.sizeUnit,
    weight: item.weightGrams == null ? null : Number(item.weightGrams),
    stones: stoneKinds.join(', ') || 'Без вставок', stoneKinds,
    stoneDetails: item.stones.map(({ carats, ...stone }) => ({ ...stone, carats: carats?.toString() ?? null })),
    condition: item.condition.toLowerCase(), conditionDescription: item.conditionDescription,
    defects: item.defects, completeness: item.completeness,
    price: price === null ? null : price <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(price) : price.toString(),
    branches: [item.branch.publicSlug], photos: [...photos.keys()], photoLabels: [...photos.values()].map(p=>p.label),
    largePhotos: [...photos.values()].map(p=>p.large),
    cardPhotos: [...photos.values()].slice(0,2).map(p=>p.thumb),
  };
}

function representative(items) {
  return items.reduce((best, item) => {
    if (!item) return best;
    if (!best) return item;
    const price = comparePrices(item.price, best.price);
    if (price < 0 || (price === 0 && item.sku < best.sku)) return item;
    return best;
  }, null);
}

function filterOptions(items) {
  const values = {
    metal: items.map(item => item.metal),
    color: items.map(item => item.color),
    fineness: items.map(item => item.fineness),
    size: items.map(item => item.sizeValue?.toString()),
    stones: items.flatMap(item => item.stones.map(stone => stone.kind)),
  };
  return Object.fromEntries(Object.entries(values).map(([field, entries]) => [
    field, [...new Set(entries.filter(value => value != null && value !== ''))]
      .sort((left, right) => String(left).localeCompare(String(right), 'ru', { numeric: true })),
  ]));
}

export function createCatalog(prisma) {
  const findProducts = (db, where, stock, take) => db.product.findMany({
    where: { ...publishedProduct, AND: [where], items: { some: stock } },
    orderBy: { slug: 'asc' },
    take,
    select: { ...productSelect, items: { where: stock, select: itemSelect } },
  });
  const snapshot = (read) => prisma.$transaction(read, { isolationLevel: 'RepeatableRead' });
  return {
    list(params) {
      return snapshot(async db => {
        const branch = params.get('branch');
        const category = params.get('category');
        const collection = params.get('collection');
        const requested = params.getAll('item');
        const stock = {
          ...publicStock,
          ...(collection === 'history' && { condition: 'USED' }),
          ...(collection === 'new' && { condition: 'NEW' }),
          ...(branch && { branch: { active: true, publicSlug: branch } }),
          ...(requested.length && { sku: { in: requested } }),
        };
        const records = await findProducts(db, {
          ...(category && { category: { slug: category } }),
          ...(collection && { collections: { some: { collection: { slug: collection, status: 'PUBLISHED' } } } }),
        }, stock);
        const branches = await db.branch.findMany({
          where: { active: true }, orderBy: [{ sortOrder: 'asc' }, { publicSlug: 'asc' }], select: branchSelect,
        });
        let metadata = {};
        if (params.get('facets') === '1') {
          const categories = await db.category.findMany({
            where: publishedCategory,
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { slug: true, name: true },
          });
          const filterItems = await db.item.findMany({
            where: { ...publicStock, product: publishedProduct },
            select: { metal: true, color: true, fineness: true, sizeValue: true, stones: { select: { kind: true } } },
          });
          const collections = await db.collection.findMany({ where: publishedCategory, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { slug: true, name: true } });
          metadata = { categories, collections, facets: filterOptions(filterItems) };
        }
        const products = records.flatMap(record => {
          const items = selectProducts(record.items.map(item => project(record, item)).filter(Boolean), params);
          if (requested.length) return items;
          const selected = representative(items);
          return selected ? [selected] : [];
        });
        return {
          demo: false, ready: true, products: selectProducts(products, params), branches: branches.map(branchDto),
          ...metadata,
        };
      });
    },
    detail(slug, sku, { related = true } = {}) {
      return snapshot(async db => {
        const [record] = await findProducts(db, { slug }, publicStock, 1);
        if (!record) return { demo: false, product: null, branches: [], related: [], alternative: false };
        const items = record.items.map(item => project(record, item)).filter(Boolean);
        const product = sku === null ? representative(items) : items.find(item => item.sku === sku);
        if (!product) return { demo: false, product: null, branches: [], related: [], alternative: Boolean(sku) };
        const branches = new Map(record.items.map(item => [item.branch.publicSlug, branchDto(item.branch)]));
        const recommendations = [];
        if (related) {
          const others = await findProducts(db, {
            slug: { not: slug },
            OR: [
              { category: { slug: product.category } },
              { collections: { some: { collection: { slug: { in: product.collections }, status: 'PUBLISHED' } } } },
            ],
          }, publicStock, 4);
          for (const other of others) {
            const recommendation = representative(other.items.map(item => project(other, item)));
          if (recommendation) recommendations.push(recommendation);
          }
        }
        return { demo: false, product, branches: [...branches.values()], related: recommendations, alternative: false };
      });
    },
  };
}

export { productSelect, itemSelect, publicStock, project, branchDto, representative };
