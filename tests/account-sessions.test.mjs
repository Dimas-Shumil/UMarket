import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { createDatabaseConfig } from '../config/database.js';
import { PrismaClient } from '../generated/prisma/client.ts';
import { loadEnv } from '../config/env.js';
import { security } from '../config/auth.js';
import { createApp } from '../app.js';
import { authRouter } from '../routes/auth.routes.js';
import { canAccessBranch } from '../services/account-session.service.js';
import { deliverOne } from '../services/mail.service.js';

test('05.3: HTTP auth, mail, concurrent consumption, session ownership and branch access', async t => {
  assert.equal(process.env.NODE_ENV, 'test');
  const env = loadEnv(), schema = 'auth_test_' + randomUUID().replaceAll('-','');
  const admin = new pg.Client({connectionString:env.DATABASE_URL}); await admin.connect();
  await admin.query('CREATE SCHEMA ' + schema);
  const config = createDatabaseConfig(env, schema);
  const db = new PrismaClient({adapter:new PrismaPg(config,{schema})});
  t.after(async()=>{await db.$disconnect();await admin.query('DROP SCHEMA ' + schema + ' CASCADE');await admin.end();});
  await admin.query('SET search_path TO ' + schema);
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  for(const entry of (await readdir(migrations,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    if(entry.isDirectory())await admin.query(await readFile(new URL(entry.name+'/migration.sql',migrations),'utf8'));
  }
  const crypt = security('ba'.repeat(32)), mail = [];
  const app = createApp({env:{...env,LOG_LEVEL:'silent'},probe:async()=>1,apiRouter:authRouter(db,crypt,env)});
  const server = app.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base='http://127.0.0.1:'+server.address().port+'/api/auth/';
  async function request(path, client={}, body, method=body?'POST':'GET', origin=env.APP_URL){
    return fetch(base+path,{method,headers:{origin,cookie:client.cookie||'','x-csrf-token':client.csrf||'','content-type':'application/json'},
      body:body?JSON.stringify(body):undefined});
  }
  async function context(cookie){
    const res=await request('context',{cookie});assert.equal(res.status,200);
    return {...await res.json(),cookie:res.headers.getSetCookie()[0]?.split(';')[0]||cookie};
  }
  const buyer=await context(), email='buyer@example.test', password='Пример пароля 123', other=await context();
  const data={email,password,consent:true,versionId:randomUUID()};
  assert.equal((await request('register',buyer,data)).status,503);
  assert.equal(await db.user.count(),0);
  const doc=await db.legalDocument.create({data:{code:'personal-data-consent',title:'Тест'}});
  const version=await db.legalVersion.create({data:{documentId:doc.id,revision:1,content:'Тест',contentHash:'test',status:'PUBLISHED',publishedAt:new Date()}});
  assert.equal((await request('register',buyer,data)).status,409);
  data.versionId=version.id;
  assert.equal((await request('register',{...buyer,csrf:other.csrf},data)).status,403);
  assert.equal((await request('register',buyer,data,'POST','https://foreign.example')).status,403);
  assert.equal((await request('register',buyer,{...data,role:'OWNER'})).status,400);
  assert.equal((await request('register',buyer,data)).status,202);
  assert.equal((await request('resend',buyer,{email})).status,202);
  assert.equal(await db.outboxMessage.count(),1);
  assert.equal(await db.employee.count(),0);
  assert.equal((await db.consentEvent.findFirst()).versionId,version.id);
  const send=()=>deliverOne(db,crypt,async m=>mail.push(m),env,'sender@example.test');
  await send();
  const original=mail[0].text.match(/\d{6}/)[0];
  const wrong=original==='000000'?'111111':'000000';
  for(let n=0;n<5;n++)assert.equal((await request('verify-contact',buyer,{email,code:wrong})).status,400);
  assert.equal((await request('verify-contact',buyer,{email,code:original})).status,400);
  await db.authChallenge.updateMany({data:{createdAt:new Date(Date.now()-65_000)}});
  assert.equal((await request('resend',buyer,{email})).status,202);
  assert.equal(await db.authChallenge.count({where:{consumedAt:null}}),1);
  await send();
  const code=mail.at(-1).text.match(/\d{6}/)[0];
  assert.equal((await request('verify-contact',other,{email,code})).status,400);
  const verify=()=>request('verify-contact',buyer,{email,code});
  assert.deepEqual((await Promise.all([verify(),verify()])).map(r=>r.status).sort(),[204,400]);
  assert.equal((await verify()).status,400);
  async function login(guest, address=email){
    const res=await request('login',guest,{email:address,password});assert.equal(res.status,204);
    const header=res.headers.getSetCookie()[0];assert.match(header,/HttpOnly/i);
    const next=await context(header.split(';')[0]);assert.notEqual(next.cookie,guest.cookie);return next;
  }
  const first=await login(buyer), second=await login(other);
  assert.equal((await request('sessions',buyer)).status,401);
  assert.equal((await request('sessions?demo=returning')).status,401);
  const sessions=await (await request('sessions',first)).json();assert.equal(sessions.length,2);
  const third=await context(), foreignEmail='second@example.test';
  await db.user.create({data:{email:foreignEmail,emailKey:foreignEmail,passwordHash:(await db.user.findFirst()).passwordHash,status:'ACTIVE',emailVerifiedAt:new Date(),profile:{create:{}}}});
  const foreign=await login(third,foreignEmail);
  assert.equal((await (await request('sessions',foreign)).json()).length,1);
  const target='sessions/'+sessions.find(s=>!s.current).id;
  assert.equal((await request(target,foreign,null,'DELETE')).status,404);
  assert.equal((await request(target,first,null,'DELETE')).status,204);
  assert.equal((await request('sessions',second)).status,401);
  const addr={recipient:'Покупатель',label:'Дом',region:'Хакасия',city:'Абакан',postal:'655000',street:'Тестовая',house:'1'};
  const accountCall=(path,client=first,body,method=body?'POST':'GET')=>fetch(base.replace('/auth/','/account/')+path,{method,headers:{origin:env.APP_URL,cookie:client.cookie,'x-csrf-token':client.csrf,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  assert.equal((await accountCall('overview',buyer)).status,401);
  const created=await Promise.all([accountCall('addresses',first,addr),accountCall('addresses',first,{...addr,label:'Работа'})]);assert.deepEqual(created.map(r=>r.status),[200,200]);
  const rows=await(await accountCall('addresses')).json();assert.equal(rows.length,2);assert.equal(rows.filter(r=>r.isDefault).length,1);
  assert.equal((await accountCall('addresses/'+rows[0].id,foreign,null,'DELETE')).status,404);
  assert.equal((await accountCall('addresses/'+rows[0].id,first,null,'DELETE')).status,204);
  assert.equal((await(await accountCall('addresses')).json())[0].isDefault,true);
  assert.deepEqual((await(await accountCall('overview')).json()).counts,{orders:0,fittings:0,collection:0,favorites:0});

  const known=await request('forgot-password',first,{email}),unknown=await request('forgot-password',first,{email:'missing@example.test'});
  assert.equal(known.status,unknown.status);assert.equal(await known.text(),await unknown.text());
  await send(); const fragment=new URLSearchParams(new URL(mail.at(-1).text.split(' ').at(-1)).hash.slice(1));
  const reset=()=>request('reset-password',foreign,{id:fragment.get('id'),secret:fragment.get('token'),password:'Обновлённый пароль 123'});
  assert.deepEqual((await Promise.all([reset(),reset()])).map(r=>r.status).sort(),[204,400]);
  assert.equal((await reset()).status,400);
  assert.equal((await request('sessions',first)).status,401);
  assert.equal((await request('login',await context(),{email,password})).status,401);
  const changedLogin=await request('login',await context(),{email,password:'Обновлённый пароль 123'});assert.equal(changedLogin.status,204);const changed=await context(changedLogin.headers.getSetCookie()[0].split(';')[0]);
  const otherLogin=await request('login',await context(),{email,password:'Обновлённый пароль 123'});const changedOther=await context(otherLogin.headers.getSetCookie()[0].split(';')[0]);
  assert.equal((await request('sessions/revoke-others',changed,{})).status,204);assert.equal((await request('sessions',changedOther)).status,401);
  assert.equal((await request('change-password',changed,{currentPassword:'неверный пароль',password:'Следующий пароль 123'})).status,401);
  const passwordResponse=await request('change-password',changed,{currentPassword:'Обновлённый пароль 123',password:'Следующий пароль 123'});assert.equal(passwordResponse.status,204);
  const rotated=await context(passwordResponse.headers.getSetCookie()[0].split(';')[0]);assert.notEqual(rotated.cookie,changed.cookie);assert.equal((await request('sessions',changed)).status,401);assert.equal((await request('sessions',rotated)).status,200);

  const user=await db.user.findUnique({where:{emailKey:foreignEmail}});
  const branches=await db.branch.findMany({take:2});
  const employee=await db.employee.create({data:{userId:user.id,role:'STAFF',assignments:{create:{branchId:branches[0].id}}}});
  assert.equal(await canAccessBranch(db,user.id,branches[0].id,['STAFF']),true);
  assert.equal(await canAccessBranch(db,user.id,branches[1].id,['STAFF']),false);
  assert.equal(await canAccessBranch(db,user.id,branches[0].id,['OWNER']),false);
  await db.employee.update({where:{id:employee.id},data:{active:false}});
  assert.equal(await canAccessBranch(db,user.id,branches[0].id,['STAFF']),false);
  assert.equal((await request('logout',foreign,{})).status,204);
  assert.equal((await request('sessions',foreign)).status,401);
});
