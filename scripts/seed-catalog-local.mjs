import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadEnv } from '../config/env.js';

const branches = ['abakan-piryatinskaya', 'abakan-chertygasheva'];
const samples = [
  {
    slug: 'test-054-honey-ring', name: 'Тест 05.4 — кольцо с геометрическим ободком',
    category: ['rings', 'Кольца'], collection: ['new', 'Новинки'], image: 'honey-ring',
    items: [
      { sku: 'JM-054-RING-01', branch: 0, status: 'AT_BRANCH', price: 6900000n, size: 17, stone: 'Бриллиант' },
      { sku: 'JM-054-RING-02', branch: 1, status: 'AT_BRANCH', price: 7900000n, size: 18, stone: 'Изумруд', used: true },
    ],
  },
  {
    slug: 'test-054-classic-ring', name: 'Тест 05.4 — классическое кольцо',
    category: ['rings', 'Кольца'], collection: ['history', 'Украшения с историей'], image: 'classic-ring',
    items: [{ sku: 'JM-054-CLASSIC-01', branch: 1, status: 'AT_BRANCH', price: 3900000n, size: 17, used: true }],
  },
  {
    slug: 'test-054-earrings', name: 'Тест 05.4 — серьги-кольца',
    category: ['earrings', 'Серьги'], collection: ['exclusive', 'Эксклюзив'], image: 'hoop-earrings',
    items: [{ sku: 'JM-054-EARRINGS-01', branch: 0, status: 'AT_BRANCH', price: 4200000n, stone: 'Бриллиант' }],
  },
  {
    slug: 'test-054-pendant', name: 'Тест 05.4 — подвеска без фото',
    category: ['pendants', 'Подвесы'], collection: ['gifts', 'Подарки'],
    items: [{ sku: 'JM-054-PENDANT-01', branch: 1, status: 'AT_BRANCH', price: null }],
  },
  {
    slug: 'test-054-sold', name: 'Тест 05.4 — проданное кольцо',
    category: ['rings', 'Кольца'], collection: ['new', 'Новинки'], image: 'statement-ring',
    items: [{ sku: 'JM-054-SOLD-01', branch: 0, status: 'SOLD', price: 2800000n, size: 16 }],
  },
  {
    slug: 'test-054-in-transit', name: 'Тест 05.4 — кольцо в пути',
    category: ['rings', 'Кольца'], collection: ['new', 'Новинки'], image: 'green-ring',
    items: [{ sku: 'JM-054-TRANSIT-01', branch: 1, status: 'IN_TRANSIT', price: 5900000n, size: 16 }],
  },
];

async function media(image) {
  if (!image) return null;
  const objectKey = 'site/images/products/' + image + '.webp';
  const file = await readFile(new URL('../' + objectKey, import.meta.url));
  return {
    objectKey, sizeBytes: BigInt(file.length), checksum: createHash('sha256').update(file).digest('hex'),
    mimeType: 'image/webp', access: 'PUBLIC',
  };
}

async function seed(prisma) {
  const samplesWithAssets = await Promise.all(samples.map(async sample => ({ ...sample, asset: await media(sample.image) })));
  return prisma.$transaction(async tx => {
    let count = 0;
    for (const sample of samplesWithAssets) {
      // Do not fabricate sales in the working database. Existing historical SOLD fixtures are retained.
      if (sample.items.some(item => ['SOLD','IN_TRANSIT'].includes(item.status))) continue;
      if (await tx.product.findUnique({ where: { slug: sample.slug }, select: { id: true } })) continue;
      const [categorySlug, categoryName] = sample.category, [collectionSlug, collectionName] = sample.collection;
      await tx.category.createMany({ data: { slug: categorySlug, name: categoryName }, skipDuplicates: true });
      const { id: categoryId } = await tx.category.findUniqueOrThrow({ where: { slug: categorySlug }, select: { id: true } });
      const [product] = await tx.product.createManyAndReturn({
        data: { slug: sample.slug, name: sample.name, status: 'PUBLISHED', categoryId }, skipDuplicates: true,
        select: { id: true },
      });
      if (!product) continue;
      count++;
      await tx.collection.createMany({ data: { slug: collectionSlug, name: collectionName }, skipDuplicates: true });
      await tx.productCollection.create({
        data: { product: { connect: { id: product.id } }, collection: { connect: { slug: collectionSlug } } },
      });
      if (sample.asset) {
        const { objectKey } = sample.asset;
        await tx.asset.createMany({ data: sample.asset, skipDuplicates: true });
        await tx.productMedia.create({
          data: { kind: 'photo', product: { connect: { id: product.id } }, asset: { connect: { objectKey } } },
        });
      }
      for (const item of sample.items) await tx.item.create({
        data: {
          sku: item.sku, product: { connect: { id: product.id } }, branch: { connect: { code: branches[item.branch] } },
          condition: item.used ? 'USED' : 'NEW', status: item.status, priceKopecks: item.price,
          metal: 'Золото', color: 'Жёлтый', fineness: 585, weightGrams: '3.250',
          ...(item.size && { sizeValue: item.size, sizeUnit: 'мм' }),
          ...(item.used && { conditionDescription: 'Небольшие следы носки.' }),
          ...(item.stone && { stones: { create: { kind: item.stone } } }),
        },
      });
    }
    return count;
  }, { timeout: 15000 });
}

let database;
try {
  const env = loadEnv();
  const url = new URL(env.DATABASE_URL);
  if (env.NODE_ENV !== 'development' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || decodeURIComponent(url.pathname) !== '/jewelry_market') {
    throw new Error('Для наполнения нужна локальная база jewelry_market в режиме development.');
  }
  const { createDatabase } = await import('../lib/prisma.js');
  database = createDatabase(env);
  await database.connect();
  const count = await seed(database.prisma);
  console.log('Добавлено изделий: ' + count + '. Существующие записи сохранены.');
} catch (error) {
  console.error(database ? 'Наполнение не выполнено. Проверьте Prisma Client, миграции и тестовые артикулы.' : 'Проверьте конфигурацию локальной базы jewelry_market и сгенерируйте Prisma Client.');
  console.error('Тип ошибки: ' + (error?.code ?? error?.name ?? 'UnknownError'));
  process.exitCode = 1;
} finally {
  await database?.disconnect();
}
