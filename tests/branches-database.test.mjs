import { sellFixture } from './helpers/trade-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { createDatabaseConfig } from '../config/database.js';
import { PrismaClient } from '../generated/prisma/client.ts';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { security } from '../config/auth.js';
import { adminRoutes } from '../routes/admin.routes.js';
import { authRouter } from '../routes/auth.routes.js';
import { issueSession } from '../services/account-session.service.js';

test('06.3: directory migration, access, history, atomic mutations and concurrent stock', async t => {
  assert.equal(process.env.NODE_ENV, 'test');
  const env = loadEnv(), schema = 'branch63_' + randomUUID().replaceAll('-','');
  const client = new pg.Client({ connectionString:env.DATABASE_URL });
  await client.connect(); await client.query('CREATE SCHEMA ' + schema);
  await client.query('SET search_path TO ' + schema);
  const db = new PrismaClient({ adapter:new PrismaPg(createDatabaseConfig(env, schema), { schema }) });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await db.$disconnect(); await client.query('DROP SCHEMA ' + schema + ' CASCADE'); await client.end();
  });
  const dir = new URL('../prisma/migrations/', import.meta.url);
  let retained;
  for (const entry of (await readdir(dir,{ withFileTypes:true })).filter(e => e.isDirectory()).sort((a,b) => a.name.localeCompare(b.name))) {
    if (entry.name.endsWith('branch_management')) {
      retained = (await client.query('UPDATE "Branch" SET name=$1 WHERE code=$2 RETURNING id', ['Своё название','abakan-piryatinskaya'])).rows[0].id;
      await client.query('INSERT INTO "AuditEvent" (id,action,"objectType","objectId",changes) VALUES ($1,$2,$3,$4,$5)', [
        randomUUID(),'EMPLOYEE_BRANCHES_CHANGED','Employee',randomUUID(),{ before:[retained], after:[] }]);
    }
    await client.query(await readFile(new URL(entry.name + '/migration.sql',dir),'utf8'));
  }
  const old = await db.branch.findUniqueOrThrow({ where:{ id:retained }, include:{ usage:true, contacts:true, services:true } });
  assert.equal(old.name,'Своё название'); assert.equal(old.publicSlug,old.code); assert.ok(old.usage);
  assert.equal(old.contacts.length,2); assert.equal(old.services.length,2);

  const crypt = security('cd'.repeat(32));
  server = createApp({ env:{ ...env, LOG_LEVEL:'silent' }, probe:async () => 1,
    admin:adminRoutes(db,crypt,env), apiRouter:authRouter(db,crypt,env) }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function identity(role) {
    const email = role.toLowerCase() + '@example.test';
    const user = await db.user.create({ data:{ email,emailKey:email,status:'ACTIVE',passwordHash:'test',
      ...(role !== 'BUYER' && { employee:{ create:{ role } } }) }, include:{ employee:true } });
    const issued = await issueSession(db,crypt,user.id,role === 'BUYER' ? 'BUYER' : 'ADMIN');
    return { employee:user.employee, headers:{ cookie:'um_admin_session=' + issued.token,
      'x-csrf-token':crypt.digest('csrf',issued.session.tokenDigest), origin:env.APP_URL, 'content-type':'application/json' } };
  }
  const owner = await identity('OWNER'), manager = await identity('MANAGER'), staff = await identity('STAFF'), buyer = await identity('BUYER');
  const api = (path, method, who, body) => fetch(base + '/api/admin' + path, { method, headers:who.headers, body:JSON.stringify(body) });
  async function json(promise, status=200) { const r = await promise; assert.equal(r.status,status,await r.clone().text()); return r.json(); }
  const input = { name:'Тестовый филиал',code:'private63',city:'Абакан',address:'Тестовый адрес',timezone:'Asia/Krasnoyarsk',services:['PICKUP'],
    hours:[{ weekday:1,opensAt:'09:00',closesAt:'17:00' }], contacts:[{ kind:'phone', value:'+73900000000' }] };
  for (const [who,expected] of [[manager,403],[staff,403],[buyer,401]]) assert.equal((await api('/branches','POST',who,input)).status,expected);
  for (const override of [{ origin:'https://foreign.invalid' },{ 'x-csrf-token':'' }]) {
    assert.equal((await api('/branches','POST',{ headers:{ ...owner.headers,...override } },input)).status,403);
  }
  const created = await json(api('/branches','POST',owner,input),201);
  const path = '/branches/' + created.id;
  assert.equal(created.version,1); assert.equal(created.hours[0].opensAt,'09:00');
  assert.equal((await api('/branches','POST',owner,input)).status,409);
  assert.equal((await api(path,'PATCH',owner,{ version:1, id:retained })).status,400);
  const race = await Promise.all(['Название А','Название Б'].map(name => api(path,'PATCH',owner,{version:1,name})));
  assert.deepEqual(race.map(r => r.status).sort(),[200,409]);
  const edited = await json(api(path,'GET',owner)); assert.equal(edited.version,2); assert.deepEqual(edited.contacts,created.contacts);
  const filtered = await json(api('/branches?q=' + encodeURIComponent('тестовый адрес') + '&status=all','GET',owner));
  assert.deepEqual(filtered.branches.map(row => row.id),[created.id]);
  const directory = async service => (await json(fetch(base + '/api/branches?service=' + service))).branches;
  const publicRow = (await directory('pickup')).find(b => b.id === created.publicSlug);
  assert.deepEqual(Object.keys(publicRow).sort(),['id','name','city','address','timezone','description','longitude','latitude','hours','contacts','services'].sort());
  assert.ok(!JSON.stringify(publicRow).includes(input.code)); assert.ok(!(await directory('fitting')).some(b => b.id === publicRow.id));

  const assign = who => api('/employees/' + who.employee.id + '/branches','PUT',owner,{branchIds:[created.id]});
  for (const who of [staff,manager]) {
    assert.equal((await api(path,'GET',who)).status,404); await json(assign(who));
    const own = await json(api(path,'GET',who)); assert.equal(own.id,created.id);
    for (const key of ['employees','stock','version']) assert.ok(!(key in own));
    assert.equal((await api('/branches?status=all','GET',who)).status,403);
  }
  const product = await db.product.create({ data:{ slug:'p', name:'Изделие', category:{create:{slug:'c',name:'Категория'}} } });
  const itemData = { sku:'ITEM63', condition:'NEW', status:'AT_BRANCH', branchId:created.id, productId:product.id };
  // The uncommitted item holds a shared branch lock until its own transaction commits.
  await client.query('BEGIN');
  const itemId = randomUUID();
  await client.query('INSERT INTO "Item" (id,sku,condition,status,"branchId","productId") VALUES ($1,$2,$3,$4,$5,$6)',
    [itemId,itemData.sku,itemData.condition,itemData.status,created.id,product.id]);
  const disabling = api(path+'/disable','POST',owner,{ version:2 });
  // Observe the wait from a third connection before releasing the stock writer.
  const blocker = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  let waiting = false;
  try {
    for (let attempt = 0; attempt < 150 && !waiting; attempt++) {
      const [row] = await db.$queryRaw`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE ${blocker}::integer = ANY(pg_blocking_pids(pid))) AS waiting`;
      waiting = row.waiting;
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
  } finally { await client.query('COMMIT'); }
  assert.ok(waiting, 'branch action must wait for uncommitted stock');
  assert.equal((await disabling).status,409);
  await db.$transaction(tx=>sellFixture(tx,{id:itemId},owner.employee));
  const off = await json(api(path+'/disable','POST',owner,{version:2})); assert.equal(off.active,false); assert.deepEqual(off.employees,[]);
  for (const who of [staff,manager]) { assert.equal((await api(path,'GET',who)).status,404); assert.equal((await assign(who)).status,400); }
  await assert.rejects(db.item.update({where:{id:itemId},data:{status:'INSPECTION'}}));
  assert.ok(!(await directory('pickup')).some(b => b.id === publicRow.id));
  assert.equal((await api(path,'DELETE',owner,{version:off.version})).status,409);
  const on = await json(api(path+'/activate','POST',owner,{version:off.version})); assert.ok(on.active);
  assert.equal((await api(path,'GET',staff)).status,404);
  const simultaneous = await Promise.all([
    assign(manager), api(path+'/disable','POST',owner,{ version:on.version }),
  ]);
  assert.ok([200,400].includes(simultaneous[0].status));
  assert.equal(simultaneous[1].status,200);
  assert.equal(await db.employeeBranch.count({where:{branchId:created.id}}),0);
  assert.equal((await api(path,'GET',manager)).status,404);
  const unused = await json(api('/branches','POST',owner,{...input,code:'unused'}),201);
  const unusedPath = '/branches/' + unused.id;
  await json(api(unusedPath+'/disable','POST',owner,{version:1}));
  assert.equal((await api(unusedPath,'DELETE',owner,{version:2})).status,204);
  assert.equal((await api(unusedPath,'GET',owner)).status,404);
  const audit = await db.auditEvent.findMany({ where:{ objectId:unused.id }, orderBy:{occurredAt:'asc'} });
  assert.deepEqual(audit.map(e => e.action),['BRANCH_CREATED','BRANCH_DISABLED','BRANCH_DELETED']);
  assert.ok(audit.every(e => e.actorId === owner.employee.id && e.requestId));
  await db.branch.updateMany({ data:{active:false} });
  assert.deepEqual(await directory('pickup'),[]);
});
