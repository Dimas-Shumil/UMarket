import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import pg from 'pg';
import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '../generated/prisma/client.ts';
import {loadEnv} from '../config/env.js';
import {createDatabaseConfig} from '../config/database.js';
// No mutation before confirming the exact local integration database.
export async function isolatedQaDatabase(t,{beforeMigration}={}){
 assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.JM_TEST_DB,'1');
 const env=loadEnv(),url=new URL(env.DATABASE_URL);
 if(url.pathname!=='/jewelry_market_test'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.hash||[...url.searchParams.keys()].some(k=>k!=='schema')||url.searchParams.getAll('schema').length>1||url.searchParams.has('schema')&&url.searchParams.get('schema')!=='public')throw new Error('QA DB: local jewelry_market_test required');
 const schema='qa866_'+randomUUID().replaceAll('-',''),sql=new pg.Client({connectionString:env.DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:10000});
 let created=false;const clients=[];await sql.connect();
 t.after(async()=>{try{for(const db of clients)await db.$disconnect();if(created){await sql.query('ROLLBACK');await sql.query('DROP SCHEMA '+schema+' CASCADE');}}finally{await sql.end();}});
 const {rows:[identity]}=await sql.query('SELECT current_database() AS database,host(inet_server_addr()) AS address');
 assert.equal(identity.database,'jewelry_market_test');assert.ok(['127.0.0.1','::1'].includes(identity.address));
 await sql.query('CREATE SCHEMA '+schema);created=true;await sql.query('SET search_path TO '+schema);
 const dir=new URL('../prisma/migrations/',import.meta.url);
 for(const n of (await readdir(dir,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name).sort()){if(n===beforeMigration)break;await sql.query(await readFile(new URL(n+'/migration.sql',dir),'utf8'));}
 const connect=()=>{const db=new PrismaClient({adapter:new PrismaPg(createDatabaseConfig(env,schema),{schema})});clients.push(db);return db;};
 return {sql,env,db:connect(),db2:connect()};
}
