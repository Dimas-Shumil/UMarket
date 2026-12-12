import {test} from 'node:test';
import assert from 'node:assert/strict';
import {branchDefinitions} from '../fixtures/definitions.mjs';
import {tradeCases,tradeKey} from '../fixtures/trade-definitions.mjs';
import {visitInHours,validVisit} from '../../services/fitting-policy.js';
import {visitBranch,visitOffset,visitMarker,parseVisitMarker,beginVisitWindow,restoreVisitWindow} from './visit-window.mjs';
const run='a'.repeat(32),original='Asia/Krasnoyarsk';
test('visit windows apply to only the seven physical check-in scenarios',()=>{
 const enabled=Object.entries(tradeCases).flatMap(([g,cs])=>Object.keys(cs).map(c=>[g,c,visitBranch(g,c)])).filter(x=>x[2]);
 assert.deepEqual(enabled,[['fittings','visit','C'],['fittings','sale','A'],['account','fittingvisit','A'],['collection','fittingpurchase','A'],['concurrency','checkin','A'],['concurrency','expiry','A'],['concurrency','fittingsale','A']]);
});
test('every UTC hour and weekday has a real, sufficiently long branch opening window',()=>{
 for(const d of branchDefinitions)for(let day=1;day<=7;day++)for(let hour=0;hour<24;hour++)for(const minute of [0,59]){
  const now=new Date(Date.UTC(2026,11,day,hour,minute)),offset=visitOffset(now,d.alias);
  const timezone=offset===null?original:parseVisitMarker(visitMarker(run,d.alias,offset)).zone;
  const b={timezone,hours:Array.from({length:7},(_,i)=>({weekday:i+1,opensAt:new Date(Date.UTC(1970,0,1,d.opens)),closesAt:new Date(Date.UTC(1970,0,1,d.closes))}))};
  assert.ok(visitInHours(b,now));assert.ok(visitInHours(b,new Date(+now+60*60000)));
  assert.ok(validVisit(new Date(+now+5*60000),now,new Date(+now+24*3600000),b,30));
 }
});
test('visit journal is canonical, bounded, and rejects malformed offsets and scopes',()=>{
 for(let offset=-11;offset<=12;offset++)for(const alias of ['A','B','C','D']){
  const key=visitMarker(run,alias,offset);assert.ok(key.length<=64);assert.deepEqual(parseVisitMarker(key),{run,alias,offset,zone:offset===0?'Etc/GMT':`Etc/GMT${offset>0?'-':'+'}${Math.abs(offset)}`});
 }
 for(const key of [`qa-visit-zone-v1:${run}:A:13`,`qa-visit-zone-v1:${run}:A:-12`,`qa-visit-zone-v1:${run}:A:01`,`qa-visit-zone-v1:${run}:A:-0`,`qa-visit-zone-v1:${run}:E:1`])assert.throws(()=>parseVisitMarker(key),/ACCEPTANCE_VISIT/);
});
// Model the transaction and its journal without connecting to any database.
function db({guard=true,locked=true,busy=false,state='RUNNING',group='account',present=true,zone=original,journal=null,failUpdate=false,failDelete=false}={}){
 const d=branchDefinitions[0],calls=[],data={zone,journal};let before;
 return {calls,data,setState(v){state=v;},async query(sql,args=[]){
  calls.push(sql);
  if(sql==='BEGIN'){before={...data};return {};}
  if(sql==='COMMIT'){before=null;return {};}
  if(sql==='ROLLBACK'){Object.assign(data,before);before=null;return {};}
  if(sql.includes('to_regclass'))return {rows:[{present}]};
  if(sql.includes('pg_backend_pid'))return {rows:[{database:guard?'jewelry_market_acceptance':'jewelry_market',role:'jewelry_market_acceptance',session_role:'jewelry_market_acceptance',address:'127.0.0.1',port:5432,locked,busy}]};
  if(sql.includes('SELECT key FROM infrastructure_markers'))return {rows:args[0].startsWith('qa-visit-zone')?(data.journal?[{key:data.journal}]:[]):[{key:tradeKey(run,group,state)}]};
  if(sql.includes('FROM "Branch" b'))return {rows:[{id:'qa-branch',name:d.name,address:d.address,city:'Абакан',description:'Синтетический филиал QA',timezone:data.zone,active:true,publicSlug:d.code,hours:7,matched:7,contact:1,contacts:1}]};
  if(sql.includes('clock_timestamp'))return {rows:[{now:new Date('2026-12-12T13:00:00Z')}]};
  if(sql.startsWith('INSERT INTO infrastructure_markers')){data.journal=args[0];return {rowCount:1};}
  if(sql.startsWith('UPDATE "Branch"')){if(failUpdate||data.zone!==args[1])return {rowCount:0};data.zone=args[2];return {rowCount:1};}
  if(sql.startsWith('DELETE FROM infrastructure_markers')){if(failDelete||data.journal!==args[0])return {rowCount:0};data.journal=null;return {rowCount:1};}
  throw new Error('Unexpected mocked query');
 }};
}
test('night window changes only the synthetic zone and restores it atomically',async()=>{
 const c=db();const key=await beginVisitWindow(c,run,'account','fittingvisit');assert.equal(c.data.journal,key);assert.equal(c.data.zone,'Etc/GMT+1');
 assert.equal(await restoreVisitWindow(c,key),true);assert.deepEqual(c.data,{zone:original,journal:null});assert.equal(await restoreVisitWindow(c),false);
});
test('a previous interrupted or failed visit is recovered before the next run',async()=>{
 for(const state of ['RUNNING','FAILED','ABORTED']){const c=db({state,zone:'Etc/GMT+1',journal:visitMarker(run,'A',-1)});assert.equal(await restoreVisitWindow(c),true);assert.deepEqual(c.data,{zone:original,journal:null});}
 const fresh=db({present:false});assert.equal(await restoreVisitWindow(fresh),false);
});
test('wrong database, foreign marker, mismatched zone and failed writes are fail-closed',async()=>{
 for(const options of [{guard:false},{locked:false},{busy:true},{state:'READY'},{group:'claims'},{zone:'UTC'},{failUpdate:true}]){const c=db(options),before={...c.data};await assert.rejects(beginVisitWindow(c,run,'account','fittingvisit'),/ACCEPTANCE_VISIT/);assert.deepEqual(c.data,before);}
 for(const options of [{zone:'UTC'},{state:'COMPLETED',zone:'Etc/GMT+1'},{failDelete:true,zone:'Etc/GMT+1'}]){const c=db({journal:visitMarker(run,'A',-1),...options}),before={...c.data};await assert.rejects(restoreVisitWindow(c),/ACCEPTANCE_VISIT/);assert.deepEqual(c.data,before);}
 const c=db();assert.equal(await beginVisitWindow(c,run,'claims','offline'),null);assert.equal(c.calls.length,0);
});
