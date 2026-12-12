import { fixtureDefinitions, fixtureId } from '../fixtures/definitions.mjs';

export const version = 1;
const branches = [
  'A','A','D','A','B','A','A','B','C','D','A','A','B','A','B','A','A','A','A','B',
  'C','A','D','A','A','A','B','B','C','D',
];

export function scenarioDefinitions(runId, retry = false) {
  const products = [], items = [];
  for (const [index, branch] of branches.entries()) {
    const slot = index + 1;
    if (retry && slot < 25) continue;
    const alias = (slot <= 24 ? 'X' : 'R') + String(slot <= 24 ? slot : slot - 24).padStart(2, '0');
    const productId = fixtureId(runId, alias + ':model');
    const sku = 'MANUAL-' + alias + '-' + runId.toUpperCase();
    const slug = 'manual-' + alias.toLowerCase() + '-' + runId;
    if (slot === 3) {
      items.push({ alias, sku, slug, branch, status: 'CREATE_IN_M09' });
      continue;
    }
    const used = [21, 23].includes(slot);
    products.push({ alias: alias + '-MODEL', id: productId, slug, name: 'QA ручная приёмка ' + alias,
      category: 'rings', collections: [used ? 'history' : 'new'] });
    items.push({ alias, id: fixtureId(runId, alias), sku, slug, productId, branch, category: 'rings',
      status: slot === 2 ? 'DRAFT' : 'AT_BRANCH', condition: used ? 'USED' : 'NEW',
      defects: used ? 'Тестовая царапина' : null, photos: used ? 3 : slot === 2 ? 1 : 2,
      document: used, oldPriceKopecks: '6200000', priceKopecks: '6000000',
      metal: 'Золото', color: 'Жёлтый', fineness: 585, weightGrams: '3.2',
      sizeValue: '17', sizeUnit: 'мм', stones: [] });
  }
  return { runId, products, items };
}

export function baseline(runId) {
  const defs = fixtureDefinitions(runId);
  const products = new Map(defs.products.map(p => [p.id, p]));
  defs.items = defs.items.map(item => ({ ...item, slug: products.get(item.productId).slug, status: 'AT_BRANCH' }));
  return defs;
}
