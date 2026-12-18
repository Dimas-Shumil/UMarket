import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { createDatabaseConfig } from '../config/database.js';
import { PrismaClient } from '../generated/prisma/client.ts';
import { loadEnv } from '../config/env.js';
import { security } from '../config/auth.js';
import { createApp } from '../app.js';
import { adminRoutes } from '../routes/admin.routes.js';
import { authRouter } from '../routes/auth.routes.js';
import { issueSession } from '../services/account-session.service.js';
import { createCatalog } from '../services/catalog.service.js';
import {claimSale} from '../services/account-claim.service.js';
import {accountPurchase,purchaseDto} from '../services/account.service.js';
import { sellInTransaction } from '../services/offline-sale.service.js';
import { reserveInTransaction, cancelInTransaction, expireReservation, expireDueReservations } from '../services/reservation.service.js';

// Run through scripts/test-db.mjs only: isolated schema on the verified _test DB.
test('07.1: populated migration, competing connections, receipts, payment guard and buyer availability', async t => {
  assert.equal(process.env.NODE_ENV, 'test');
  const env = { ...loadEnv(), LOG_LEVEL: 'silent', CATALOG_DEMO: false };
  const schema = 'reservation71_' + randomUUID().replaceAll('-', '');
  const sql = new pg.Client(env.DATABASE_URL);
  let db, server, schemaCreated;
  t.after(async () => {
    try {
      if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      await db?.$disconnect();
      if (schemaCreated) { await sql.query('ROLLBACK'); await sql.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    } finally { await sql.end(); }
  });
  await sql.connect();
  await sql.query('CREATE SCHEMA ' + schema);
  schemaCreated = true;
  await sql.query('SET search_path TO ' + schema);
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  const dirs = (await readdir(migrations, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name).sort();
  const migration = '20261210070100_reservations';
  assert.ok(dirs.includes(migration));
  for (const name of dirs.filter(n => n < migration)) {
    await sql.query(await readFile(new URL(name + '/migration.sql', migrations), 'utf8'));
  }
  const [{ id: branchId }, { id: otherBranch }] = (await sql.query('SELECT id FROM "Branch" WHERE active ORDER BY code LIMIT 2')).rows;
  const productId = randomUUID(), a = randomUUID(), b = randomUUID(), draft = randomUUID();
  await sql.query(`INSERT INTO "Product" (id,slug,name,status,"categoryId")
    SELECT $1,'reserve-ring','Кольцо','PUBLISHED',id FROM "Category" WHERE slug='rings'`, [productId]);
  for (const [id, sku, status, price] of [[a, 'RES-A', 'AT_BRANCH', 10000], [b, 'RES-B', 'AT_BRANCH', 20000], [draft, 'RES-DRAFT', 'DRAFT', 30000]]) {
    await sql.query(`INSERT INTO "Item" (id,sku,condition,status,"productId","branchId","priceKopecks")
      VALUES ($1,$2,'NEW',$3,$4,$5,$6)`, [id, sku, status, productId, branchId, price]);
  }
  const before = (await sql.query('SELECT * FROM "Item" ORDER BY sku')).rows;
  for (const name of dirs.filter(n => n >= migration)) {
    await sql.query(await readFile(new URL(name + '/migration.sql', migrations), 'utf8'));
  }
  assert.deepEqual((await sql.query('SELECT * FROM "Item" ORDER BY sku')).rows,
    before.map(item => ({ ...item, isDemo: false })));
  const adapter = new PrismaPg(createDatabaseConfig(env, schema), { schema });
  db = new PrismaClient({ adapter });
  // Check real pooled session timezone, including the independent transaction path.
  assert.equal((await db.$queryRaw`SELECT current_setting('TimeZone') AS zone`)[0].zone, 'UTC');
  await db.$transaction(async tx => {
    assert.equal((await tx.$queryRaw`SELECT current_setting('TimeZone') AS zone`)[0].zone, 'UTC');
  });
  const crypt = security('cd'.repeat(32));
  async function identity(role, branches = []) {
    const email = randomUUID() + '@reserve.test';
    const user = await db.user.create({ data: { email, emailKey: email, status: 'ACTIVE', passwordHash: 'test',
      employee: { create: { role, assignments: { create: branches.map(branchId => ({ branchId })) } } } }, include: { employee: true } });
    const issued = await issueSession(db, crypt, user.id, 'ADMIN');
    return { actor: user.employee, headers: { cookie: 'um_admin_session=' + issued.token,
      'x-csrf-token': crypt.digest('csrf', issued.session.tokenDigest) } };
  }
  const owner = await identity('OWNER'), manager = await identity('MANAGER', [branchId]),
    other = await identity('MANAGER', [otherBranch]), staff = await identity('STAFF', [branchId]);
  const guest = await issueSession(db, crypt);
  const buyer = { headers: { cookie: 'um_session=' + guest.token, 'x-csrf-token': crypt.digest('csrf', guest.session.tokenDigest) } };
  server = createApp({ env, probe: async () => 1, rateLimitOptions: { limit: 500 }, admin: adminRoutes(db, crypt, env),
    apiRouter: authRouter(db, crypt, env), catalog: createCatalog(db) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'http://127.0.0.1:' + server.address().port;
  const call = (path, method = 'GET', body, who = owner) => fetch(host + path, { method, headers: {
    ...who.headers, origin: env.APP_URL, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
  async function json(response, status = 200) {
    const r = await response, body = await r.text();
    assert.equal(r.status, status, body);
    return body ? JSON.parse(body) : null;
  }
  const input = (itemId, purpose = 'PURCHASE') => ({ itemId, purpose, operationId: randomUUID(), customerName:'Тестовый клиент', customerPhone:'+79990000001' });
  const cancellation = reservationId => ({ reservationId, operationId: randomUUID() });
  const api = '/api/admin/reservations';
  const hold = (body, who = manager) => call(api, 'POST', body, who);
  const cancel = (body, who = manager) => call(api + '/' + body.reservationId + '/cancel', 'POST', { operationId: body.operationId }, who);
  const cart = () => json(call('/api/shopping', 'GET', undefined, buyer));
  const catalog = sku => call('/api/catalog/reserve-ring?item=' + sku);
  const transaction = fn => db.$transaction(fn, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 });
  const reserve = body => transaction(tx => reserveInTransaction(tx, manager.actor, body, undefined, crypt));
  const release = body => transaction(tx => cancelInTransaction(tx, manager.actor, body));
  const active = itemId => db.reservation.count({ where: { itemId, status: 'ACTIVE' } });
  const overdue = async id => { await db.reservation.update({ where: { id }, data: {
    createdAt: new Date(Date.now() - 172800000), expiresAt: new Date(Date.now() - 60000) } }); };

  // API boundary: buyers cannot reserve directly; staff may create, but cannot reserve an unavailable draft.
  assert.equal((await hold(input(a), other)).status, 404);
  assert.equal((await hold(input(draft), staff)).status, 409);
  assert.equal((await hold(input(a), buyer)).status, 401);
  assert.equal((await hold(input(a), { headers: { cookie: manager.headers.cookie } })).status, 403);
  assert.equal((await hold({ ...input(a), expiresAt: new Date().toISOString() })).status, 400);
  await json(hold(input(draft)), 409);
  // Cart is not a reservation. Save both items before the competing holds.
  for (const sku of ['RES-A', 'RES-B']) await json(call('/api/shopping/cart', 'PUT', { sku }, buyer), 204);
  assert.equal(await db.reservation.count(), 0);
  assert.equal((await cart()).total, '30000');
  assert.equal((await json(catalog('RES-A'))).product.sku, 'RES-A');

  // No global staff advisory lock here: separate interactive transactions compete on Item itself.
  const purchase = input(a), fitting = input(a, 'FITTING');
  const outcomes = await Promise.all([reserve(purchase), reserve(fitting)]);
  assert.deepEqual(outcomes.map(x => x.status).sort(), [201, 409]);
  const winner = outcomes.findIndex(x => x.status === 201);
  const won = outcomes[winner], lost = outcomes[1 - winner];
  const wonInput = [purchase, fitting][winner], lostInput = [purchase, fitting][1 - winner];
  const first = won.result;
  assert.equal(+new Date(first.expiresAt) - +new Date(first.createdAt), first.purpose === 'PURCHASE' ? 7200000 : 86400000);
  assert.equal(await active(a), 1);
  assert.deepEqual(await reserve(wonInput), won);
  assert.deepEqual(await reserve(lostInput), lost);
  assert.equal((await reserve({ ...wonInput, purpose: wonInput.purpose === 'FITTING' ? 'PURCHASE' : 'FITTING' })).status, 409);
  assert.equal((await reserve({ ...wonInput, itemId: b })).status, 409);
  assert.deepEqual(await json(hold(wonInput), 201), first);

  // The SQL index is a second line of defense, independent of the service.
  await assert.rejects(sql.query(`INSERT INTO "Reservation" (id,"itemId","branchId","createdById",purpose,"expiresAt")
    VALUES ($1,$2,$3,$4,'FITTING',now()+interval '1 hour')`, [randomUUID(), a, branchId, manager.actor.id]), { code: '23505' });
  await assert.rejects(sql.query(`UPDATE "Item" SET status='SOLD' WHERE id=$1`, [a]), { code: '23514' });
  assert.equal((await json(call('/api/admin/items/' + a))).reserved, true);
  assert.deepEqual((await json(call('/api/admin/items/' + a))).commands, ['price']);
  assert.equal((await catalog('RES-A')).status, 404);
  assert.equal((await json(call('/api/catalog/reserve-ring'))).product.sku, 'RES-B');
  assert.equal((await json(call('/api/catalog'))).products.find(p => p.slug === 'reserve-ring').sku, 'RES-B');
  const blocked = await cart();
  assert.equal(blocked.total, '20000');
  assert.equal(blocked.cart.find(r => r.key === 'RES-A').reason, 'Экземпляр зарезервирован');
  assert.equal(blocked.cart.find(r => r.key === 'RES-A').product, null);
  assert.equal((await call('/api/shopping/cart', 'PUT', { sku: 'RES-A' }, buyer)).status, 409);
  assert.equal((await call('/checkout', 'GET', undefined, buyer)).status, 200);

  const independentInput = input(b, 'PICKUP');
  const retries = await Promise.all([reserve(independentInput), reserve(independentInput)]);
  assert.equal(retries[0].status, 201);
  assert.deepEqual(retries[0], retries[1]);
  const second = retries[0].result;
  assert.equal(+new Date(second.expiresAt) - +new Date(second.createdAt), 172800000);
  assert.equal(await active(b), 1);
  assert.equal((await cart()).total, '0');
  assert.equal((await call('/api/catalog/reserve-ring')).status, 404);

  const cancelFirst = cancellation(first.id);
  assert.equal((await cancel(cancelFirst, other)).status, 404);
  const cancelled = await json(cancel(cancelFirst));
  assert.equal(cancelled.status, 'CANCELLED');
  assert.deepEqual(await json(cancel(cancelFirst)), cancelled);
  assert.equal((await cancel({ ...cancelFirst, reservationId: second.id })).status, 409);
  assert.equal(await active(a), 0);
  assert.equal((await cart()).total, '10000');
  // Both the successful and rejected create receipts remain stable after cancellation.
  assert.deepEqual(await reserve(wonInput), won);
  assert.deepEqual(await reserve(lostInput), lost);
  const newer = (await reserve(input(a))).result;
  assert.ok(newer && newer.id !== first.id);
  assert.equal((await release(cancellation(first.id))).result.status, 'CANCELLED');
  assert.equal((await expireReservation(db, first.id)).result.status, 'CANCELLED');
  assert.equal(await active(a), 1);

  // Unknown/pending/successful payment states block expiration AND manual release.
  await overdue(second.id);
  for (const paymentState of ['UNKNOWN', 'PENDING', 'SUCCEEDED']) {
    await db.reservation.update({ where: { id: second.id }, data: { paymentState } });
    assert.equal((await expireReservation(db, second.id)).status, 409);
    assert.equal((await release(cancellation(second.id))).status, 409);
    await expireDueReservations(db);
    assert.equal(await active(b), 1);
  }
  // Test fixture simulates authoritative reconciliation, not a public state setter.
  await db.reservation.update({ where: { id: second.id }, data: { paymentState: 'CONFIRMED_UNPAID' } });
  await expireDueReservations(db);
  assert.equal((await expireReservation(db, second.id)).result.status, 'EXPIRED');
  assert.equal(await active(b), 0);
  assert.equal((await cart()).total, '20000');
  assert.equal((await json(catalog('RES-B'))).product.sku, 'RES-B');

  // An early expiry does not release; race of expiry and a new create has one active hold at most.
  assert.equal((await expireReservation(db, newer.id)).result.status, 'ACTIVE');
  await overdue(newer.id);
  const raceInput = input(a, 'FITTING');
  const [expired, raced] = await Promise.all([expireReservation(db, newer.id), reserve(raceInput)]);
  assert.equal(expired.result.status, 'EXPIRED');
  assert.ok([201, 409].includes(raced.status));
  const next = raced.status === 201 ? raced : await reserve(input(a, 'FITTING'));
  assert.equal(next.status, 201);
  assert.equal(await active(a), 1);
  assert.equal((await expireReservation(db, newer.id)).result.status, 'EXPIRED');
  assert.equal((await release(cancellation(newer.id))).result.status, 'EXPIRED');
  assert.equal(await active(a), 1);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: a } })).status, 'AT_BRANCH');
  assert.equal(await db.auditEvent.count({ where: { objectType: 'Item', objectId: a, action: 'RESERVATION_CREATED' } }), 3);
  assert.equal(await db.auditEvent.count({ where: { objectType: 'Item', objectId: a, action: 'RESERVATION_CANCELLED' } }), 1);
  assert.equal(await db.auditEvent.count({ where: { objectType: 'Item', objectId: a, action: 'RESERVATION_EXPIRED' } }), 1);
  // 07.2: versioned settings, manual discount, buyer proof and immutable sale receipts.
  const staffHold=await json(hold(input(b,'FITTING'),staff),201);
  assert.match(staffHold.confirmationCode,/^[A-F0-9]{16}$/);
  assert.equal(staffHold.reservedPriceKopecks,'20000');
  assert.equal((await cancel(cancellation(staffHold.id),staff)).status,403);
  const listed=await json(call(api+'?q='+staffHold.id,'GET',undefined,staff));
  assert.equal(listed.rows.length,1);assert.equal(listed.rows[0].customerPhone,'•••0001');
  assert.ok(!JSON.stringify(listed).includes(staffHold.confirmationCode));
  assert.equal((await call(api+'/'+staffHold.id,'GET',undefined,other)).status,404);
  const extPath=api+'/'+staffHold.id+'/extend';
  const ext={operationId:randomUUID(),hours:24,reason:'Согласовано с покупателем'};
  assert.equal((await call(extPath,'POST',ext,staff)).status,403);
  const extended=await json(call(extPath,'POST',ext,manager));
  assert.equal(+new Date(extended.expiresAt)-+new Date(staffHold.expiresAt),86400000);
  assert.equal((await call(extPath,'POST',{...ext,operationId:randomUUID()},manager)).status,409);
  assert.equal((await json(call(api+'/'+staffHold.id+'/history'))).rows.length,2);
  assert.equal((await call(api+'/'+staffHold.id+'/code','POST',{},manager)).status,403);
  assert.equal((await json(call(api+'/'+staffHold.id+'/code','POST',{},staff))).confirmationCode,staffHold.confirmationCode);
  const settingsPath='/api/admin/settings/reservations';
  const initial=await json(call(settingsPath));
  const settingsInput={version:initial.version,purchaseHours:3,fittingHours:36,pickupHours:48};
  assert.equal((await call(settingsPath,'PATCH',settingsInput,staff)).status,403);
  await json(call(settingsPath,'PATCH',settingsInput));
  assert.equal((await call(settingsPath,'PATCH',settingsInput)).status,409);
  assert.equal((await json(call(api+'/'+staffHold.id))).expiresAt,extended.expiresAt);
  const salesSettingsPath='/api/admin/settings/sales';
  const policy=await json(call(salesSettingsPath));
  assert.equal((await call(salesSettingsPath,'PATCH',{version:policy.version,staffDiscountLimitBps:1000,managerDiscountLimitBps:1500},staff)).status,403);
  const originalStock=await db.item.findUniqueOrThrow({where:{id:b}});
  await json(call('/api/admin/items/'+b+'/price','PATCH',{operationId:randomUUID(),version:originalStock.version,priceKopecks:'18000',reason:'Снижение цены магазина'},manager));
  assert.equal((await json(call(api+'/'+staffHold.id))).reservedPriceKopecks,'20000');
  const stock=await db.item.findUniqueOrThrow({where:{id:b}});
  const saleInput={itemId:b,reservationId:staffHold.id,confirmationCode:staffHold.confirmationCode,operationId:randomUUID(),version:stock.version,settingsVersion:policy.version,expectedCatalogKopecks:'18000',expectedBaseKopecks:'18000',expectedTotalKopecks:'17100',discountMode:'percent',discountValue:'500',discountReason:'Индивидуальная скидка',paymentMethod:'CARD'};
  const sales='/api/admin/sales';
  assert.equal((await call(sales,'POST',saleInput,other)).status,404);
  const {reservationId,confirmationCode,...freeInput}=saleInput;
  assert.equal((await call(sales,'POST',{...freeInput,operationId:randomUUID()},staff)).status,409);
  assert.equal((await call(sales,'POST',{...saleInput,operationId:randomUUID(),confirmationCode:'0000000000000000'},staff)).status,409);
  assert.equal((await db.reservation.findUniqueOrThrow({where:{id:staffHold.id}})).failedAttempts,1);
  for(const paymentState of ['UNKNOWN','PENDING','SUCCEEDED']){
    await db.reservation.update({where:{id:staffHold.id},data:{paymentState}});
    assert.equal((await call(sales,'POST',{...saleInput,operationId:randomUUID()},staff)).status,409);
  }
  await db.reservation.update({where:{id:staffHold.id},data:{paymentState:'CONFIRMED_UNPAID'}});
  assert.equal((await call(sales,'POST',{...saleInput,operationId:randomUUID(),discountValue:'501',expectedTotalKopecks:'17099'},staff)).status,409);
  assert.equal((await call(sales,'POST',{...saleInput,operationId:randomUUID(),discountReason:''},staff)).status,409);
  const sale=await json(call(sales,'POST',saleInput,staff),201);
  assert.equal(sale.priceKopecks,'17100');assert.equal(sale.discountKopecks,'900');
  assert.deepEqual(await json(call(sales,'POST',saleInput,staff),201),sale);
  assert.equal((await call(sales,'POST',{...saleInput,expectedTotalKopecks:'17101'},staff)).status,409);
  assert.equal((await db.item.findUniqueOrThrow({where:{id:b}})).status,'SOLD');
  assert.equal((await db.reservation.findUniqueOrThrow({where:{id:staffHold.id}})).status,'COMPLETED');
  assert.equal(await db.offlineSale.count({where:{itemId:b}}),1);
  assert.equal((await cart()).cart.find(r=>r.key==='RES-B').reason,'Продано');
  assert.equal((await call(sales+'/'+sale.id,'GET',undefined,other)).status,404);
  assert.equal((await call(sales+'/'+sale.id+'/claim','POST',{},other)).status,404);
  const claim=await json(call(sales+'/'+sale.id+'/claim','POST',{},staff));assert.match(claim.code,/^[A-Z2-9]{5}(?:-[A-Z2-9]{5}){3}$/);
  const accountForSale=async()=>{const email=randomUUID()+'@reserve.test';const user=await db.user.create({data:{email,emailKey:email,status:'ACTIVE',emailVerifiedAt:new Date(),passwordHash:'test',profile:{create:{}}},include:{profile:true}});return {user,...await issueSession(db,crypt,user.id)};};
  const buyersForSale=await Promise.all([accountForSale(),accountForSale()]);const links=await Promise.allSettled(buyersForSale.map(x=>claimSale(db,x.session,claim.code,crypt)));assert.equal(links.filter(x=>x.status==='fulfilled').length,1);const winnerIndex=links.findIndex(x=>x.status==='fulfilled');
  const winningCustomer=buyersForSale[winnerIndex].user.profile.id;const owned=purchaseDto(await accountPurchase(db,winningCustomer,sale.id));assert.equal(owned.source.type,'OFFLINE');assert.equal(owned.priceKopecks,'17100');
  await assert.rejects(accountPurchase(db,buyersForSale[1-winnerIndex].user.profile.id,sale.id),e=>e.status===404);await assert.rejects(claimSale(db,buyersForSale[winnerIndex].session,claim.code,crypt),e=>e.status===404);

  const receipts=await db.reservationOperation.findMany();assert.ok(!JSON.stringify(receipts).includes(staffHold.confirmationCode));
  await assert.rejects(sql.query('UPDATE "Item" SET status=\'AT_BRANCH\' WHERE id=$1',[b]),{code:'23514'});
  await assert.rejects(sql.query('DELETE FROM "OfflineSale" WHERE id=$1',[sale.id]),{code:'23514'});
  // Independent connections, not the global administrative advisory lock.
  const free=await db.item.create({data:{sku:'SALE-RACE',productId,branchId,condition:'NEW',status:'AT_BRANCH',priceKopecks:10000n}});
  await assert.rejects(sql.query('UPDATE "Item" SET status=\'SOLD\' WHERE id=$1',[free.id]),{code:'23514'});
  const makeSale=()=>({itemId:free.id,operationId:randomUUID(),version:free.version,settingsVersion:policy.version,expectedCatalogKopecks:'10000',expectedBaseKopecks:'10000',expectedTotalKopecks:'10000',discountMode:'percent',discountValue:'0',discountReason:'',paymentMethod:'CASH'});
  const simultaneous=await Promise.all([makeSale(),makeSale()].map(body=>transaction(tx=>sellInTransaction(tx,manager.actor,body,undefined,crypt))));
  assert.deepEqual(simultaneous.map(x=>x.status).sort(),[201,409]);
  assert.equal(await db.offlineSale.count({where:{itemId:free.id}}),1);
  for(const purpose of ['PURCHASE','FITTING']){
    const item=await db.item.create({data:{sku:'RACE-'+purpose,productId,branchId,condition:'NEW',status:'AT_BRANCH',priceKopecks:10000n}});
    const body={...makeSale(),itemId:item.id,version:item.version};
    const [holdResult,saleResult]=await Promise.all([reserve(input(item.id,purpose)),transaction(tx=>sellInTransaction(tx,manager.actor,body,undefined,crypt))]);
    assert.deepEqual([holdResult.status,saleResult.status].sort(),[201,409]);
  }

  // Old active holds are not assigned invented customer details or prices.
  const legacyItem=await db.item.create({data:{sku:'LEGACY-RES',productId,branchId,condition:'NEW',status:'AT_BRANCH',priceKopecks:10000n}});
  const legacy=await db.reservation.create({data:{itemId:legacyItem.id,branchId,createdById:owner.actor.id,purpose:'PICKUP',paymentState:'NOT_STARTED',expiresAt:new Date(Date.now()+3600000)}});
  const storedLegacy = (await sql.query(`SELECT "expiresAt", "createdAt", status, "paymentState",
    "expiresAt" > clock_timestamp() AS unexpired FROM "Reservation" WHERE id=$1`, [legacy.id])).rows[0];
  assert.equal(storedLegacy.status, 'ACTIVE');
  assert.equal(storedLegacy.paymentState, 'NOT_STARTED');
  assert.equal(storedLegacy.unexpired, true, 'Legacy fixture must be active according to PostgreSQL');
  assert.equal(+storedLegacy.expiresAt, +legacy.expiresAt, 'Prisma must preserve the actual expiry instant');
  assert.equal(+storedLegacy.createdAt, +legacy.createdAt, 'Prisma must preserve the actual creation instant');
  const identify={operationId:randomUUID(),customerName:'Старый клиент',customerPhone:'+79990000002',reservedPriceKopecks:'9500',reason:'Подтверждена согласованная стоимость'};
  assert.equal((await call(api+'/'+legacy.id+'/identify','POST',identify,staff)).status,403);
  const identified=await json(call(api+'/'+legacy.id+'/identify','POST',identify,manager));
  assert.equal(identified.reservedPriceKopecks,'9500');assert.match(identified.confirmationCode,/^[A-F0-9]{16}$/);
  assert.deepEqual(await json(call(api+'/'+legacy.id+'/identify','POST',identify,manager)),identified);
  assert.equal((await call(api+'/'+legacy.id+'/identify','POST',{...identify,operationId:randomUUID()},manager)).status,409);
  assert.equal((await call(api+'/'+legacy.id+'/code','POST',{},owner)).status,403);
  // Settings changes affect new holds, not pre-existing ones.
  const newItem=await db.item.create({data:{sku:'TTL-NEW',productId,branchId,condition:'NEW',status:'AT_BRANCH',priceKopecks:10000n}});
  const changedTtl=await json(hold(input(newItem.id,'PURCHASE')),201);
  assert.equal(+new Date(changedTtl.expiresAt)-+new Date(changedTtl.createdAt),10800000);
  // Wrong-code throttling survives committed business conflicts and is not reset by retry.
  const holdItem=await db.item.findUniqueOrThrow({where:{id:legacyItem.id}});
  const legacySale={...makeSale(),itemId:legacyItem.id,reservationId:legacy.id,confirmationCode:'0000000000000000',version:holdItem.version,expectedBaseKopecks:'9500',expectedTotalKopecks:'9500'};
  for(let n=0;n<5;n++)assert.equal((await call(sales,'POST',{...legacySale,operationId:randomUUID()},manager)).status,409);
  const limited=await db.reservation.findUniqueOrThrow({where:{id:legacy.id}});assert.equal(limited.failedAttempts,5);assert.ok(limited.blockedUntil>new Date());
  assert.equal((await call(sales,'POST',{...legacySale,operationId:randomUUID(),confirmationCode:identified.confirmationCode},manager)).status,409);

  // Sale/cancel and sale/expiry serialize under the same item lock.
  for(const kind of ['cancel','expire']) {
    const item=await db.item.create({data:{sku:'RACE-'+kind.toUpperCase(),productId,branchId,condition:'NEW',status:'AT_BRANCH',priceKopecks:10000n}});
    const h=(await reserve(input(item.id,'FITTING'))).result;
    const fresh=await db.item.findUniqueOrThrow({where:{id:item.id}});
    const body={...makeSale(),itemId:item.id,version:fresh.version,reservationId:h.id,confirmationCode:h.confirmationCode};
    if(kind==='expire')await overdue(h.id);
    const [sold,closed]=await Promise.all([transaction(tx=>sellInTransaction(tx,manager.actor,body,undefined,crypt)),kind==='cancel'?release(cancellation(h.id)):expireReservation(db,h.id)]);
    if(kind==='expire'){assert.equal(sold.status,409);assert.equal(closed.result.status,'EXPIRED');}
    else if(sold.status===201){assert.equal(closed.status,409);assert.equal((await db.reservation.findUniqueOrThrow({where:{id:h.id}})).status,'COMPLETED');}
    else {assert.equal(sold.status,409);assert.equal(closed.result.status,'CANCELLED');}
  }
  const rollbackItem=await db.item.create({data:{sku:'SALE-ROLLBACK',productId,branchId,condition:'NEW',status:'AT_BRANCH',priceKopecks:10000n}});
  const rollbackBody={...makeSale(),itemId:rollbackItem.id,version:rollbackItem.version};
  const forced=new Error('forced rollback');
  await assert.rejects(transaction(async tx=>{assert.equal((await sellInTransaction(tx,manager.actor,rollbackBody,undefined,crypt)).status,201);throw forced;}),error=>error===forced);
  assert.equal((await db.item.findUniqueOrThrow({where:{id:rollbackItem.id}})).status,'AT_BRANCH');
  assert.equal(await db.offlineSale.count({where:{itemId:rollbackItem.id}}),0);
  assert.equal(await db.reservationOperation.count({where:{id:rollbackBody.operationId}}),0);
  const changedPolicy=await json(call(salesSettingsPath,'PATCH',{version:policy.version,staffDiscountLimitBps:1000,managerDiscountLimitBps:2000}));
  assert.equal(changedPolicy.staffDiscountLimitBps,1000);
  assert.equal((await call(sales,'POST',{...rollbackBody,operationId:randomUUID()},staff)).status,409);
  const newSale=await json(call(sales,'POST',{...rollbackBody,operationId:randomUUID(),settingsVersion:changedPolicy.version,discountValue:'1000',discountReason:'Новый лимит',expectedTotalKopecks:'9000'},staff),201);
  assert.equal(newSale.discountLimitSnapshot,1000);

});

test('07.2 migration preserves historical SOLD items and old holds without inventing sales', async t=>{
  assert.equal(process.env.NODE_ENV,'test');
  const env=loadEnv(), schema='migration72_'+randomUUID().replaceAll('-',''), sql=new pg.Client(env.DATABASE_URL);
  await sql.connect();let created=false;
  t.after(async()=>{try{if(created){await sql.query('ROLLBACK');await sql.query('DROP SCHEMA '+schema+' CASCADE');}}finally{await sql.end();}});
  await sql.query('CREATE SCHEMA '+schema);created=true;await sql.query('SET search_path TO '+schema);
  const migrations=new URL('../prisma/migrations/',import.meta.url), names=(await readdir(migrations,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name).sort();
  const apply=async n=>sql.query(await readFile(new URL(n+'/migration.sql',migrations),'utf8'));
  for(const n of names.filter(n=>n<'20261210070200'))await apply(n);
  const branch=(await sql.query('SELECT id FROM "Branch" WHERE active ORDER BY code LIMIT 1')).rows[0].id;
  const uid=randomUUID(),emp=randomUUID(),product=randomUUID(),sold=randomUUID(),held=randomUUID(),reservation=randomUUID();
  await sql.query('INSERT INTO "User" (id,email,"emailKey","passwordHash",status) VALUES ($1,$2,$2,\'test\',\'ACTIVE\')',[uid,'migration72@example.test']);
  await sql.query('INSERT INTO "Employee" (id,role,"userId") VALUES ($1,\'OWNER\',$2)',[emp,uid]);
  await sql.query(`INSERT INTO "Product" (id,slug,name,status,"categoryId") SELECT $1,'migration72','Тест','PUBLISHED',id FROM "Category" WHERE slug='rings'`,[product]);
  await sql.query(`INSERT INTO "Item" (id,sku,condition,status,"productId","branchId","priceKopecks") VALUES ($1,'M72-SOLD','NEW','SOLD',$3,$4,10000),($2,'M72-HELD','NEW','AT_BRANCH',$3,$4,20000)`,[sold,held,product,branch]);
  await sql.query(`INSERT INTO "Reservation" (id,"itemId","branchId","createdById",purpose,"paymentState","expiresAt") VALUES ($1,$2,$3,$4,'FITTING','NOT_STARTED',now()+interval '1 hour')`,[reservation,held,branch,emp]);
  const old=(await sql.query('SELECT * FROM "Reservation" WHERE id=$1',[reservation])).rows[0];
  for(const n of names.filter(n=>n>='20261210070200'))await apply(n);
  const after=(await sql.query('SELECT * FROM "Reservation" WHERE id=$1',[reservation])).rows[0];
  for(const k of Object.keys(old))assert.deepEqual(after[k],old[k],k);
  assert.equal(after.customerName,null);assert.equal(after.reservedPriceKopecks,null);
  assert.equal((await sql.query('SELECT status FROM "Item" WHERE id=$1',[sold])).rows[0].status,'SOLD');
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM "OfflineSale"')).rows[0].n,0);
  assert.equal((await sql.query('SELECT "purchaseHours" FROM "ReservationSettings" WHERE id=1')).rows[0].purchaseHours,2);
});
