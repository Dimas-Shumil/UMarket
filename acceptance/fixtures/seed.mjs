import { readFile,writeFile,rename,readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptanceSettings,DATABASE,ROLE } from '../environment.mjs';
import { storagePaths,bindStorage } from '../helpers/storage.mjs';
import { fixtureDefinitions } from './definitions.mjs';
import { baseData } from './base.mjs';
import { createAccounts } from './accounts.mjs';
import { createCatalogFixtures } from './catalog.mjs';
import { verifyRun,hasActivity } from './verify.mjs';
import { runKey,runPrefix,selectRun,transition,planRun } from './lifecycle.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const env=process.env,mode=process.argv[2];
let database,db,createdRun,phase='конфигурация';
function fail(message){throw new Error(`ACCEPTANCE_FIXTURES: ${message}`);}
async function assertParentGuard(){
  const pid=Number(env.JM_ACCEPTANCE_GUARD_PID);
  if(!Number.isSafeInteger(pid)||pid<=0)fail('запуск только через acceptance/run.mjs.');
  const [row]=await db.$queryRaw`SELECT current_database() AS database,current_user::text AS role,session_user::text AS session_role,host(inet_server_addr()) AS address,inet_server_port() AS port, EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE l.pid=${pid}::int AND l.locktype='advisory' AND l.classid=80601 AND l.objid=1 AND l.objsubid=2 AND l.granted AND l.mode='ExclusiveLock' AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND a.usename=current_user AND a.application_name='umarket-acceptance-guard') AS locked`;
  if(row?.database!==DATABASE||row.role!==ROLE||row.session_role!==ROLE||row.address!=='127.0.0.1'||row.port!==5432||!row.locked)fail('не подтверждена блокировка родительского защитного контура.');
}
async function main(){
  if(env.JM_ACCEPTANCE_RUN!=='1'||env.NODE_ENV!=='development'||!['seed','seed-new','seed-check','run-check'].includes(mode)||process.argv.length!==3)fail('запуск только через acceptance/run.mjs.');
  acceptanceSettings({ACCEPTANCE_DATABASE_URL:env.DATABASE_URL,ACCEPTANCE_AUTH_MASTER_KEY:env.AUTH_MASTER_KEY});
  if(env.SMTP_HOST!=='127.0.0.1'||env.SMTP_PORT!=='1026'||env.SMTP_SECURE!=='false'||env.SMTP_USER||env.SMTP_PASS||env.CATALOG_DEMO!=='0'||env.APP_URL!=='http://127.0.0.1:3001')fail('небезопасная конфигурация.');
  const {createDatabase}=await import('../../lib/prisma.js');database=createDatabase(env);db=database.prisma;await database.connect();await assertParentGuard();
  const write=mode==='seed'||mode==='seed-new';
  const paths=await storagePaths(root);
  if(path.relative(paths.uploads,path.resolve(env.UPLOADS_DIR??''))!=='')fail('неверный путь загрузок.');
  phase='хранилище';await bindStorage(db,paths,{create:write});
  const rows=await db.infrastructureMarker.findMany({where:{key:{startsWith:runPrefix}},orderBy:[{createdAt:'desc'},{key:'desc'}]});
  const current=selectRun(rows),plan=planRun(mode,current),defs=fixtureDefinitions(plan.runId);
  phase='постоянная инфраструктура';const outboxBefore=await db.outboxMessage.count();
  const base=await baseData(db,{create:write});
  const manifestPath=path.join(paths.manifests,`${plan.runId}.json`);
  if(plan.create){
    if(current?.state==='INITIALIZING')await transition(db,current.runId,'INITIALIZING','FAILED');
    if(current?.state==='READY'&&await hasActivity(db,fixtureDefinitions(current.runId)))await transition(db,current.runId,'READY','USED');
    await assertParentGuard();await db.infrastructureMarker.create({data:{key:runKey(plan.runId,'INITIALIZING')}});createdRun=plan.runId;
    phase='аккаунты';await createAccounts(db,plan.runId,base);await assertParentGuard();phase='товары и медиа';await createCatalogFixtures(db,env,defs,base,assertParentGuard);await assertParentGuard();
  }else if(await hasActivity(db,defs)){
    if(write)await transition(db,plan.runId,'READY','USED');
    fail('текущий набор использован; выполните npm run test:e2e:seed:new. История сохранена.');
  }
  phase='проверка целостности';const manifest=await verifyRun(db,env,defs,base);await assertParentGuard();
  if(await db.outboxMessage.count()!==outboxBefore)fail('во время генерации изменилась почтовая очередь.');
  if(plan.create){
    const temp=manifestPath+'.tmp';await writeFile(temp,JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});await rename(temp,manifestPath);await transition(db,plan.runId,'INITIALIZING','READY');createdRun=undefined;
  }else{
    const previous=JSON.parse(await readFile(manifestPath,'utf8'));
    if(JSON.stringify(previous)!==JSON.stringify(manifest))fail('manifest не совпадает с фактическими данными; автоматическая перезапись запрещена.');
  }
  console.log(`QA READY: ${plan.runId}; ${JSON.stringify(manifest.counts)}; наборов всего: ${rows.length+Number(plan.create)}; manifests: ${(await readdir(paths.manifests)).filter(x=>x.endsWith('.json')).length}.`);
}
try{await main();}catch(e){
  if(createdRun&&db){try{await assertParentGuard();await transition(db,createdRun,'INITIALIZING','FAILED');}catch{/* INITIALIZING remains a blocked, recoverable marker */}}
  const message=String(e?.message??'');
  // Only controlled fixture messages and safe diagnostic identifiers; never dump Prisma input/credentials.
  console.error(message.startsWith('ACCEPTANCE_FIXTURES:')?message:`ACCEPTANCE_FIXTURES: подготовка/проверка не выполнена, фаза: ${phase} (${e?.name??'Error'}${/^P\d{4}$/.test(e?.code??'')?': '+e.code:''}). ${e?.name==='AssertionError'?'Нарушена целостность набора.':''} Новый набор создаётся только через seed:new.`);
  process.exitCode=1;
}finally{await database?.disconnect();}
