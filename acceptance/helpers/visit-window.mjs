import {branchDefinitions,assertRunId} from '../fixtures/definitions.mjs';
import {tradeCases,parseTradeKey} from '../fixtures/trade-definitions.mjs';
import {DATABASE,ROLE} from '../environment.mjs';

// Only physical check-in scenarios need the branch to be open right now.
// Real PostgreSQL time, deadlines, service policies and branch hours stay intact.
const visits=Object.freeze({fittings:['visit','sale'],account:['fittingvisit'],collection:['fittingpurchase'],concurrency:['checkin','expiry','fittingsale']});
const original='Asia/Krasnoyarsk',prefix='qa-visit-zone-v1:';
const fail=()=>{throw new Error('ACCEPTANCE_VISIT: не подтверждён безопасный контур времени примерки; изменения запрещены.');};
export function visitBranch(group,name){
 if(!Object.hasOwn(visits,group)||!visits[group].includes(name))return null;
 const alias=tradeCases[group][name];
 if(!/^[A-D]$/.test(alias))fail();return alias;
}
const zoneFor=offset=>offset===0?'Etc/GMT':`Etc/GMT${offset>0?'-':'+'}${Math.abs(offset)}`;
function hourAt(date,zone){return Number(new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',hourCycle:'h23'}).format(date));}
export function visitOffset(date,alias){
 const d=branchDefinitions.find(b=>b.alias===alias);if(!d||!Number.isFinite(+date))fail();
 const h=hourAt(date,original);
 // Allow time for setup and check-in; avoid the closing boundary entirely.
 if(h>=d.opens+1&&h<d.closes-2)return null;
 return 12-date.getUTCHours();
}
export function visitMarker(run,alias,offset){
 assertRunId(run);if(!/^[A-D]$/.test(alias)||!Number.isInteger(offset)||offset< -11||offset>12)fail();
 return `${prefix}${run}:${alias}:${offset}`;
}
export function parseVisitMarker(key){
 const m=/^qa-visit-zone-v1:([a-f0-9]{32}):([A-D]):(-?\d{1,2})$/.exec(key);
 if(!m||visitMarker(m[1],m[2],Number(m[3]))!==key)fail();
 return {run:m[1],alias:m[2],offset:Number(m[3]),zone:zoneFor(Number(m[3]))};
}
async function isolated(client){
 const {rows:[r]}=await client.query(`SELECT current_database() AS database,current_user::text AS role,session_user::text AS session_role,host(inet_server_addr()) AS address,inet_server_port() AS port,
 EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=80601 AND objid=1 AND objsubid=2 AND granted AND mode='ExclusiveLock' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS locked,
 EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS busy`);
 if(r?.database!==DATABASE||r.role!==ROLE||r.session_role!==ROLE||r.address!=='127.0.0.1'||r.port!==5432||r.locked!==true||r.busy!==false)fail();
}
async function transaction(client,fn){
 await client.query('BEGIN');try{await isolated(client);const result=await fn();await client.query('COMMIT');return result;}catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
}
async function markers(client){return (await client.query('SELECT key FROM infrastructure_markers WHERE key LIKE $1 FOR UPDATE',[prefix+'%'])).rows;}
async function branch(client,alias,expected){
 const d=branchDefinitions.find(b=>b.alias===alias);if(!d)fail();
 const {rows}=await client.query(`SELECT b.id,b.name,b.address,b.city,b.description,b.timezone,b.active,b."publicSlug",(SELECT count(*)::int FROM "BranchHours" h WHERE h."branchId"=b.id) AS hours,
 (SELECT count(DISTINCT h.weekday)::int FROM "BranchHours" h WHERE h."branchId"=b.id AND h."opensAt"=make_time($2::int,0,0) AND h."closesAt"=make_time($3::int,0,0) AND h.weekday BETWEEN 1 AND 7) AS matched,
 (SELECT count(*)::int FROM "BranchContact" c WHERE c."branchId"=b.id AND c.kind='email' AND c.value=$4) AS contact,
 (SELECT count(*)::int FROM "BranchContact" c WHERE c."branchId"=b.id) AS contacts
 FROM "Branch" b WHERE b.code=$1 FOR UPDATE`,[d.code,d.opens,d.closes,d.email]);
 const b=rows[0];if(rows.length!==1||!b.active||b.name!==d.name||b.address!==d.address||b.city!=='Абакан'||b.description!=='Синтетический филиал QA'||b.publicSlug!==d.code||b.timezone!==expected||b.hours!==7||b.matched!==7||b.contact!==1||b.contacts!==1)fail();return b.id;
}
async function tradeScope(client,run,alias,states,group){
 const {rows}=await client.query('SELECT key FROM infrastructure_markers WHERE key LIKE $1 FOR UPDATE',['qa-trade-v1:'+run+':%']);
 if(rows.length!==1)fail();const d=parseTradeKey(rows[0].key);
 if(d.runId!==run||!states.includes(d.state)||(group&&d.group!==group)||!Object.hasOwn(visits,d.group)||!visits[d.group].some(n=>visitBranch(d.group,n)===alias))fail();
}
async function changeZone(client,id,from,to){
 const r=await client.query('UPDATE "Branch" SET timezone=$3 WHERE id=$1 AND timezone=$2',[id,from,to]);if(r.rowCount!==1)fail();
}
export async function beginVisitWindow(client,run,group,name){
 const alias=visitBranch(group,name);if(!alias)return null;
 return transaction(client,async()=>{
  if((await markers(client)).length)fail();await tradeScope(client,run,alias,['RUNNING'],group);
  const id=await branch(client,alias,original);
  const {rows:[r]}=await client.query('SELECT clock_timestamp() AS now');
  const offset=visitOffset(r.now,alias);if(offset===null)return null;
  const key=visitMarker(run,alias,offset),{zone}=parseVisitMarker(key);
  // Atomic journal and mutation: a crash can leave neither or both, never an untracked change.
  await client.query('INSERT INTO infrastructure_markers(key) VALUES($1)',[key]);
  await changeZone(client,id,original,zone);return key;
 });
}
export async function restoreVisitWindow(client,expectedKey=null){
 // Preflight/migrate also work on a fresh database without the marker table.
 const {rows:[r]}=await client.query("SELECT to_regclass('public.infrastructure_markers') IS NOT NULL AS present");
 if(!r?.present){if(expectedKey)fail();return false;}
 return transaction(client,async()=>{
  const rows=await markers(client);if(!rows.length){if(expectedKey)fail();return false;}
  if(rows.length!==1||(expectedKey&&rows[0].key!==expectedKey))fail();
  const {run,alias,zone}=parseVisitMarker(rows[0].key);
  await tradeScope(client,run,alias,['RUNNING','FAILED','ABORTED']);
  const id=await branch(client,alias,zone);await changeZone(client,id,zone,original);
  const removed=await client.query('DELETE FROM infrastructure_markers WHERE key=$1',[rows[0].key]);if(removed.rowCount!==1)fail();return true;
 });
}
