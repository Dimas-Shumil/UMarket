import { sellFixture,transitFixture,receiveFixture } from './helpers/trade-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { createDatabaseConfig } from '../config/database.js';
import { PrismaClient } from '../generated/prisma/client.ts';
import { loadEnv } from '../config/env.js';
import { security, hashPassword } from '../config/auth.js';
import { authRouter } from '../routes/auth.routes.js';
import { createApp } from '../app.js';

test('05.5: guests, concurrent merge, item identity, availability, import receipts and buyer isolation', async t => {
  assert.equal(process.env.NODE_ENV,'test');
  const env = loadEnv(), schema = 'buyer_' + randomUUID().replaceAll('-','');
  const admin = new pg.Client({ connectionString: env.DATABASE_URL });
  await admin.connect();
  await admin.query('CREATE SCHEMA ' + schema);
  await admin.query('SET search_path TO ' + schema);
  const db = new PrismaClient({ adapter: new PrismaPg(createDatabaseConfig(env, schema), { schema }) });
  t.after(async () => { await db.$disconnect(); await admin.query('DROP SCHEMA '+schema+' CASCADE'); await admin.end(); });
  const dir = new URL('../prisma/migrations/', import.meta.url);
  for (const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) await admin.query(await readFile(new URL(entry.name+'/migration.sql',dir),'utf8'));
  }
  const crypt = security('cd'.repeat(32)), password='Длинный пароль 123';
  const passwordHash=await hashPassword(password);
  for (const email of ['a@example.test','b@example.test']) await db.user.create({data:{
    email,emailKey:email,passwordHash,status:'ACTIVE',emailVerifiedAt:new Date(),profile:{create:{}} }});
  const branches=await db.branch.findMany({take:2,orderBy:{code:'asc'}});
  const ring=await db.product.create({data:{slug:'ring',name:'Кольцо',status:'PUBLISHED',
    category:{connect:{slug:'rings'}},items:{create:['SKU-A','SKU-B'].map((sku,i)=>({
      sku,condition:'NEW',status:'AT_BRANCH',priceKopecks:i?7900000n:6900000n,branchId:branches[i].id }))}}});
  const server=createApp({env:{...env,LOG_LEVEL:'silent'},apiRouter:authRouter(db,crypt,env),probe:async()=>1}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const call=(who,path,method='GET',body)=>fetch(base+path,{method,headers:{cookie:who?.cookie||'',origin:env.APP_URL,
    'X-CSRF-Token':who?.csrf||'','Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  async function ok(who,path,method,body) {
    const res=await call(who,path,method,body);
    assert.ok(res.ok,method+' '+path+' '+res.status+' '+await res.clone().text());
    return res;
  }
  async function ctx(cookie) {
    const res=await ok({cookie},'auth/context');
    return {...await res.json(),cookie:res.headers.getSetCookie()[0]?.split(';')[0]||cookie};
  }
  async function login(guest,email) {
    const res=await ok(guest,'auth/login','POST',{email,password});
    return ctx(res.headers.getSetCookie()[0].split(';')[0]);
  }
  const get=async who=>(await ok(who,'shopping')).json();
  assert.equal((await get()).cart.length,0);assert.equal(await db.session.count(),0);
  const a=await login(await ctx(),'a@example.test'), g=await ctx();
  assert.equal(await db.shoppingList.count(),0);
  assert.equal((await call({...g,csrf:a.csrf},'shopping/cart','PUT',{sku:'SKU-B'})).status,403);
  for(const buyer of [a,g]) await ok(buyer,'shopping/favorites','PUT',{slug:'ring'});
  await ok(a,'shopping/cart','PUT',{sku:'SKU-A'});
  const batch={importId:randomUUID(),favorites:['ring'],cart:['SKU-B','unknown']};
  const imports=await Promise.all([1,2].map(async()=> (await ok(g,'shopping/import','POST',batch)).json()));
  assert.deepEqual(imports,[{added:1,matched:1,missing:1},{added:1,matched:1,missing:1}]);
  await ok(g,'shopping/cart','PUT',{sku:'SKU-A'});
  const [second,race]=await Promise.all([login(g,'a@example.test'),call(g,'shopping/cart','PUT',{sku:'SKU-B'})]);
  assert.ok([204,403].includes(race.status));
  assert.equal((await call(g,'auth/login','POST',{email:'a@example.test',password})).status,403);
  const merged=await get(a);
  assert.deepEqual(merged.counts,{favorites:1,cart:2});assert.equal(merged.total,'14800000');
  const line=merged.cart.find(row=>row.key==='SKU-B'), item={sku:'SKU-B'};
  await db.item.update({where:item,data:{priceKopecks:8000050}});
  assert.equal((await get(second)).total,'14900050');
  const moving=await db.$transaction(tx=>transitFixture(tx,item,branches[0].id));
  assert.equal((await get(a)).cart.find(row=>row.id===line.id).reason,'В перемещении');
  await db.$transaction(tx=>receiveFixture(tx,moving));
  assert.deepEqual((await get(a)).cart.find(row=>row.id===line.id).product.branches,[branches[0].code]);
  await db.$transaction(tx=>sellFixture(tx,item));
  assert.equal((await get(a)).total,'6900000');
  assert.equal((await call(a,'shopping/cart','PUT',item)).status,409);
  await ok(second,'shopping/cart/'+line.id,'DELETE');
  await ok(second,'shopping/import','POST',batch);
  assert.equal((await get(a)).cart.length,1);
  const b=await login(await ctx(),'b@example.test');
  assert.equal((await call(b,'shopping/import','POST',batch)).status,409);
  await ok(b,'shopping/cart/'+merged.cart[0].id,'DELETE');
  assert.equal((await get(b)).cart.length,0);
  const profile={firstName:' Анна ',lastName:'',phone:'8 (999) 111-22-33'};
  assert.equal((await call(g,'account/profile')).status,401);
  assert.equal((await call({...a,csrf:b.csrf},'account/profile','PATCH',profile)).status,403);
  assert.equal((await call(a,'account/profile','PATCH',{...profile,email:'x@example.test'})).status,400);
  await ok(a,'account/profile','PATCH',profile);
  assert.deepEqual(await (await ok(second,'account/profile')).json(),{firstName:'Анна',lastName:null,phone:'+79991112233',email:'a@example.test'});
  assert.equal((await (await ok(b,'account/profile')).json()).firstName,null);
  await db.product.update({where:{id:ring.id},data:{status:'ARCHIVED'}});
  const hidden=await get(a);
  for(const row of [...hidden.cart,...hidden.favorites]) { assert.equal(row.product,null);assert.equal(row.key,null); }
  await ok(second,'shopping/cart/'+hidden.cart[0].id,'DELETE');
  await ok(second,'auth/logout','POST',{});
  assert.equal((await get(second)).favorites.length,0);
  assert.equal((await get(a)).favorites.length,1);
  const switched=await login(a,'b@example.test');
  assert.equal((await get(switched)).favorites.length,0);
  assert.equal((await get(await login(await ctx(),'a@example.test'))).favorites.length,1);
});
