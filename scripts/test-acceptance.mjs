import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {readFile,writeFile,mkdir,open,rm,rename,access} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {checkedDirectory} from '../acceptance/helpers/storage.mjs';
import {validNode,e2eSummary,mergeNodeReports,expectedE2e,renderSummary} from '../acceptance/reporters/acceptance-report.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));process.chdir(root);
const tmp=await checkedDirectory(resolve(root,'tmp')),runs=await checkedDirectory(resolve(tmp,'acceptance-runs'));
if(process.argv[2]==='report'&&process.argv.length===3){const id=(await readFile(resolve(runs,'latest.txt'),'utf8')).trim();if(!/^[a-f0-9]{32}$/.test(id))throw new Error('QA report pointer invalid');const path=resolve(runs,id,'summary.html');await access(path);console.log('Windows CMD: start "" "'+path+'"');if(process.platform==='win32'){const child=spawn('rundll32.exe',['url.dll,FileProtocolHandler',path],{detached:true,stdio:'ignore',windowsHide:true});child.on('error',()=>{});child.unref();}process.exit(0);}
const financial=process.argv.length===3&&process.argv[2]==='financial';
const stage=financial?'09.8':'08.6.7';
if(process.argv.length!==2&&!financial)throw new Error('QA invalid arguments');
let lock;const lockPath=resolve(runs,'complex.lock');try{lock=await open(lockPath,'wx',0o600);}catch{console.error('QA BLOCKED: комплексная приёмка уже запущена либо осталась аварийная блокировка. Не удалять её до проверки процессов.');process.exit(2);}
const runId=randomBytes(16).toString('hex'),runDir=resolve(runs,runId);await mkdir(runDir,{mode:0o700});const groupDir=await checkedDirectory(resolve(runDir,'groups'));
const startedAt=new Date().toISOString(),started=Date.now();let interrupted=false,active,commit=null,worktreeDirty=null,audit=null,phases={},integrity={},status='BLOCKED';const reports=new Map(),nodes=[];
const ids=['environment','preflight','syntax','scss','unit','database','e2e','audit'];const groups=ids.map(id=>({id,status:'BLOCKED',durationMs:0}));
const limits=[...(financial?['09.4B, реальные платежи и возвраты не активированы.','Mock-фискализация покрывает только исходный платёж; реальные чеки возврата не реализованы.','Ручная проверка, диагностика pg и прежних HTTP 404: NOT RUN до отдельного подтверждения.','Новый экземпляр worker/клиента моделирует восстановление; принудительное завершение отдельного процесса требует ручной проверки.']:[]),'Chromium: браузерная эмуляция не равна реальному iPhone/Safari.','Автоматизированные проверки не являются сертификацией WCAG.','Смоделированные ответы API проверяют UI, а не серверную механику.','Визуальная приёмка и полная проверка контраста сложных фонов выполняются вручную.','Неполные аварийные manifests (если имеются) сохранены и отдельно посчитаны; их содержимое не объявляется проверенным.','UI-проверки используют базовые данные только для чтения; реальные продажи выполняются существующими торговыми группами.'];
function interrupt(){interrupted=true;if(active&&process.platform!=='win32')active.kill('SIGTERM');}
process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
const safeEnv={...process.env};delete safeEnv.JM_TEST_DB;delete safeEnv.NODE_OPTIONS;for(const k of Object.keys(safeEnv))if(/^PG[A-Z_]/i.test(k))delete safeEnv[k];
function exec(file,args,{capture=false,env=safeEnv}={}){return new Promise(resolveResult=>{if(interrupted)return resolveResult({code:null,output:''});const child=spawn(file,args,{cwd:root,env,windowsHide:true,stdio:['ignore',capture?'pipe':'ignore','ignore']});active=child;let output='',overflow=false;child.stdout?.on('data',b=>{if(output.length+b.length>16*1024*1024){overflow=true;return;}output+=b;});child.once('error',()=>{active=null;resolveResult({code:null,output:''});});child.once('close',(code,signal)=>{active=null;resolveResult({code:overflow?null:code,signal,output:overflow?'':output});});});}
const node=(args,options)=>exec(process.execPath,args,options);
const npm=(args,options)=>process.env.npm_execpath?node([process.env.npm_execpath,...args],options):Promise.resolve({code:null,output:''});
async function readJson(path){try{return JSON.parse(await readFile(path,'utf8'));}catch{return null;}}
async function save(name,value){await writeFile(resolve(groupDir,name+'.json'),JSON.stringify(value,null,2),{flag:'wx',mode:0o600});}
async function group(id,fn){const g=groups.find(g=>g.id===id),start=Date.now();if(interrupted)return false;console.log('QA '+id+' ...');try{g.status=await fn();}catch{g.status='FAIL';}g.durationMs=Date.now()-start;console.log('QA '+id+': '+g.status);return g.status==='PASS';}
try{
 console.log('QA RUN: '+runId);
 const envOk=await group('environment',async()=>{const v=process.versions.node.split('.').map(Number);if(v[0]!==24||v[1]<7||!process.env.npm_execpath)return 'BLOCKED';const git=await exec('git',['rev-parse','HEAD'],{capture:true});if(git.code===0&&/^[a-f0-9]{40}$/.test(git.output.trim()))commit=git.output.trim();const worktree=await exec('git',['status','--porcelain'],{capture:true});if(worktree.code===0)worktreeDirty=Boolean(worktree.output.trim());return commit&&worktreeDirty!==null?'PASS':'BLOCKED';});
 // Preflight is read-only except the existing recovery of an interrupted visit window.
 // The E2E runner repeats guard acquisition, because this invocation releases the lock.
 const preflight=envOk&&await group('preflight',async()=>((await node(['acceptance/run.mjs','preflight'])).code===0?'PASS':'BLOCKED'));
 if(preflight){
  const syntax=await group('syntax',async()=>((await node(['scripts/check.mjs'])).code===0?'PASS':'FAIL'));
  const scss=syntax&&await group('scss',async()=>((await npm(['run','scss'])).code===0?'PASS':'FAIL'));
  if(scss){
   const unit=await group('unit',async()=>{const pkg=JSON.parse(await readFile('package.json','utf8')),prefix='node --test ';if(!pkg.scripts.test.startsWith(prefix))return 'BLOCKED';const files=pkg.scripts.test.slice(prefix.length).split(' ');if(!files.length||!files.every(x=>/^(tests|acceptance)\/[a-z0-9/.-]+\.test\.mjs$/i.test(x)))return 'BLOCKED';const res=await node(['--test','--test-reporter='+pathToFileURL(resolve('acceptance/reporters/safe-node-reporter.mjs')).href,...files],{capture:true});let report;try{report=JSON.parse(res.output);await save('unit',report);nodes.push(report);}catch{return 'FAIL';}return res.code===0&&validNode(report)&&report.counts.passed>=240?'PASS':'FAIL';});
   const database=unit&&await group('database',async()=>{const res=await node(['scripts/test-db.mjs','--safe-report',runId]);const a=await readJson(resolve(groupDir,'database.json')),b=await readJson(resolve(groupDir,'database-extra.json'));if(a)nodes.push(a);if(b)nodes.push(b);return res.code===2?'BLOCKED':res.code===0&&validNode(a)&&validNode(b)&&a.counts.passed+b.counts.passed===24&&a.counts.skipped+b.counts.skipped===0?'PASS':'FAIL';});
   if(database)await group('e2e',async()=>{const res=await node(['acceptance/run.mjs','acceptance',runId]);const state=await readJson(resolve(runDir,'e2e-status.json'));if(state?.runId===runId)phases=state.phases??{};integrity={before:await readJson(resolve(groupDir,'integrity-before.json')),after:await readJson(resolve(groupDir,'integrity-after.json'))};for(const plan of expectedE2e){const report=await readJson(resolve(groupDir,'e2e',plan.name+'.json'));if(report)reports.set(plan.name,report);}return state?.interrupted?'ABORTED':res.code===0&&state?.status==='PASS'&&['guard','mailpit','migrations','fixtures','integrityBefore','integrityAfter','regression'].every(k=>phases[k]===true)&&integrity.before&&integrity.after&&e2eSummary(reports).complete?'PASS':!phases.guard||!phases.mailpit||!phases.migrations||!phases.fixtures?'BLOCKED':'FAIL';});
  }
  await group('audit',async()=>{const res=await npm(['audit','--json'],{capture:true});let v;try{v=JSON.parse(res.output)?.metadata?.vulnerabilities;}catch{return 'BLOCKED';}const levels=['info','low','moderate','high','critical','total'];if(!v||!levels.every(k=>Number.isSafeInteger(v[k])&&v[k]>=0))return 'BLOCKED';audit=Object.fromEntries(levels.map(k=>[k,v[k]]));await save('dependency-audit',audit);return res.code===0&&audit.total===0?'PASS':'FAIL';});
 }
 status=interrupted?'ABORTED':groups.some(g=>g.status==='FAIL')?'FAIL':groups.every(g=>g.status==='PASS')?'PASS':'BLOCKED';
}catch{status=interrupted?'ABORTED':'FAIL';}finally{
 try{const data={schemaVersion:1,runId,stage,startedAt,durationMs:Date.now()-started,version:'0.1.0',commit,worktreeDirty,status,environment:{node:process.versions.node,platform:process.platform,browser:'Chromium',prisma:'7.10.0 (lock)',postgresql:'см. локальную проверку версии'},groups,...(financial&&{financialAcceptance:{
  baseline:'9d8bd84',scope:'ISOLATED_QA',realOperations:'BLOCKED',stageAcceptance:'PENDING_MANUAL',
  manual:'NOT RUN',diagnostics:{pg:'NOT RUN',historical404:'NOT RUN'},
  findings:[{id:'F09-01',severity:'HIGH',description:'Дубли внешних идентификаторов делали вывод об отсутствии ненадёжным',resolution:'Исправлен compareBatch; регрессия в financial.test.mjs'},{id:'F09-02',severity:'HIGH',description:'Строгая локальная проверка целевой БД применялась только в safe-report',resolution:'Единый preflight test-db и ограничение параметров isolatedQaDatabase'}],
  matrix:[
   {id:'PAYMENT',sources:['payment-database.test.mjs','yookassa-database.test.mjs']},
   {id:'WEBHOOK_SYNC',sources:['payment-sync-database.test.mjs']},
   {id:'FISCAL_MOCK',sources:['fiscalization-database.test.mjs','refund-database.test.mjs']},
   {id:'FULFILLMENT',sources:['fulfillment-database.test.mjs','refund-database.test.mjs']},
   {id:'REFUND_AND_RECONCILIATION',sources:['refund-database.test.mjs','yookassa-database.test.mjs']},
   {id:'HTTP_SQL_SECURITY',sources:['refund-database.test.mjs','payment-database.test.mjs','payment-sync-database.test.mjs']},
   {id:'OFFLINE_COMPARISON',sources:['financial.test.mjs','financial-acceptance.test.mjs']}
  ].map(c=>({...c,status:c.sources.every(source=>nodes.some(n=>n.rows.some(r=>r.source==='tests/'+source&&r.status==='passed')))&&c.sources.every(source=>nodes.filter(n=>n.rows.some(r=>r.source==='tests/'+source)).every(n=>validNode(n)))?'PASS':c.sources.some(source=>nodes.some(n=>n.rows.some(r=>r.source==='tests/'+source&&['failed','cancelled','todo'].includes(r.status))))?'FAIL':'NOT RUN'})),
  browser:'См. E2E ADMIN_FINANCES',restartProcess:'NOT RUN',customerConditions:'Ответы заказчика, реальная фискализация, согласованный отдельный sandbox ЮKassa'
 }}),node:mergeNodeReports(nodes),e2e:e2eSummary(reports),phases,integrity,audit,limitations:limits};await writeFile(resolve(runDir,'summary.json'),JSON.stringify(data,null,2),{flag:'wx',mode:0o600});await writeFile(resolve(runDir,'summary.html'),renderSummary(data),{flag:'wx',mode:0o600});const txt=`UMarket ${stage} — ${status}\nRUN ${runId}\n${groups.map(g=>g.id+': '+g.status).join('\n')}\nNode unique passed: ${data.node.passed}\nE2E: ${data.e2e.passed}/${data.e2e.expected}\n${financial?JSON.stringify(data.financialAcceptance,null,2)+'\n':''}`;await writeFile(resolve(runDir,'summary.txt'),txt,{flag:'wx',mode:0o600});const latest=resolve(runs,'latest-'+runId+'.tmp');await writeFile(latest,runId+'\n',{flag:'wx',mode:0o600});await rename(latest,resolve(runs,'latest.txt'));console.log(txt+'Отчёт: tmp/acceptance-runs/'+runId+'/summary.html');}catch{status='FAIL';console.error('QA: итоговый отчёт не записан.');}
 finally{await lock.close();await rm(lockPath,{force:true});}
 process.exitCode=status==='PASS'?0:status==='ABORTED'?130:status==='BLOCKED'?2:1;
}
