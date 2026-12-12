import {createHash} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {parseTradeKey,tradePrefix} from '../fixtures/trade-definitions.mjs';
import {parseRunKey,runPrefix} from '../fixtures/lifecycle.mjs';
// Executed only by the runner after its PostgreSQL guard and advisory lock.
// Compare stable identity/snapshot fields, not mutable lifecycle timestamps/statuses.
const tables={Item:['id','sku','productId'],Order:['id','number','createdAt','itemsTotalKopecks','currency'],OrderItem:['id','orderId','itemId','productId','reservationId','unitPriceKopecks','currency','snapshot'],OfflineSale:['id','itemId','operationId','priceKopecks','currency','snapshot','soldAt'],Reservation:['id','itemId','purpose','createdAt'],Transfer:['id','itemId','sourceBranchId','destinationBranchId','createdAt'],FittingRequest:['id','number','itemId','reservationId','snapshot'],ConsultationRequest:['id','number','createdAt'],AuditEvent:['id','action','objectType','objectId','occurredAt'],OutboxMessage:['id','kind','operationId','dedupKey','createdAt'],OrderItemMedia:['id','orderItemId','assetId'],OfflineSaleMedia:['id','saleId','assetId'],OrderItemDocument:['id','orderItemId','assetId'],OfflineSaleDocument:['id','saleId','assetId']};
const q=s=>'"'+s+'"';
export async function historySnapshot(client,manifestDir){
 const {rows}=await client.query('SELECT key FROM infrastructure_markers WHERE key LIKE $1 OR key LIKE $2',[runPrefix+'%',tradePrefix+'%']);
 const bases=new Map(),trades=new Map(),history=new Map();
 for(const {key} of rows){if(key.startsWith(runPrefix)){const b=parseRunKey(key);if(bases.has(b.runId))throw new Error('ACCEPTANCE_INTEGRITY: duplicate base');bases.set(b.runId,b.state);}else{const t=parseTradeKey(key);if(trades.has(t.runId))throw new Error('ACCEPTANCE_INTEGRITY: duplicate trade');trades.set(t.runId,t);}}
 for(const [table,cols] of Object.entries(tables)){
  const {rows}=await client.query(`SELECT ${cols.map(q).join(',')} FROM ${q(table)}`);
  history.set(table,new Map(rows.map(r=>[r.id,createHash('sha256').update(JSON.stringify(r)).digest('hex')])));
 }
 let incompleteManifests=0;
 if(manifestDir)for(const t of trades.values()){try{const st=await lstat(resolve(manifestDir,t.runId+'.json'));if(!st.isFile()||st.isSymbolicLink())throw new Error('ACCEPTANCE_INTEGRITY: unsafe manifest');}catch(error){if(error.code!=='ENOENT'||!['INITIALIZING','FAILED','ABORTED'].includes(t.state))throw error;incompleteManifests++;}}
 return {bases,trades,history,incompleteManifests};
}
export function compareHistory(before,after){
 for(const [id,state] of before.bases)if(after.bases.get(id)!==state)throw new Error('ACCEPTANCE_INTEGRITY: base history changed');
 for(const [id,t] of before.trades){const a=after.trades.get(id);if(!a||a.group!==t.group||a.state!==t.state&&!(t.state==='RUNNING'&&a.state==='ABORTED'))throw new Error('ACCEPTANCE_INTEGRITY: trade marker changed');}
 for(const [table,rows] of before.history){const actual=after.history.get(table);for(const [id,hash] of rows)if(actual?.get(id)!==hash)throw new Error('ACCEPTANCE_INTEGRITY: historical record changed');}
}
export function integrityCounts(snapshot){return {bases:snapshot.bases.size,readyBases:[...snapshot.bases.values()].filter(x=>x==='READY').length,tradeMarkers:snapshot.trades.size,incompleteManifests:snapshot.incompleteManifests??0,items:snapshot.history.get('Item')?.size??0,historicalRecords:Object.fromEntries([...snapshot.history].map(([t,m])=>[t,m.size]))};}
