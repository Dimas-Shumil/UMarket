import {tradeEmailPattern,tradePrefix,tradeCases,parseTradeKey,tradeDefinitions,tradeEmail} from '../fixtures/trade-definitions.mjs';
import {fixtureId} from '../fixtures/definitions.mjs';
import {orderMailKinds,logisticsMailEvents} from '../../services/order-notification.service.js';
const fail=()=>{throw new Error('ACCEPTANCE_MAIL: неизвестное или несогласованное торговое задание.');};
async function scope(client,email){
 const match=tradeEmailPattern.exec(email??'');if(!match)fail();
 const [,name,run]=match;
 const {rows:markers}=await client.query('SELECT key FROM infrastructure_markers WHERE key LIKE $1',[tradePrefix+run+':%']);
 if(markers.length!==1)fail();
 const {group,state}=parseTradeKey(markers[0].key);
 const extended=['security','concurrency'].includes(group);
 const scenario=Object.keys(tradeCases[group]??{}).find(k=>k.toLowerCase()===name||(extended&&email.startsWith('qa-customer-')&&'other'+k.toLowerCase()===name));
 if(!scenario||!['RUNNING','COMPLETED','FAILED','ABORTED'].includes(state))fail();
 const def=tradeDefinitions(run,group),c=def.cases[scenario];
 return {group,scenario,run,c,allowed:new Set(c.aliases.map(a=>def.items.find(i=>i.alias===a).sku))};
}
async function checkItems(client,id,order,allowed){
 const {rows:items}=await client.query(order?`SELECT i.sku FROM "OrderItem" l JOIN "Item" i ON i.id=l."itemId" WHERE l."orderId"::text=$1`:`SELECT i.sku FROM "FittingRequest" f JOIN "Item" i ON i.id=f."itemId" WHERE f.id::text=$1`,[id]);
 if(!items.length||items.some(i=>!allowed.has(i.sku)))fail();
}
async function claimJob(client,job,payload,loadManifest){
 const {rows:[row]}=await client.query(`SELECT c.id,c."customerId",o.id AS "orderId",o.number,o.email,o."originalClaimEmail",o."guestSessionId",o."customerId" AS "originalCustomerId",u.email AS "buyerEmail",u."emailVerifiedAt",u.status AS "userStatus" FROM "OrderClaimChallenge" c JOIN "Order" o ON o.id=c."orderId" JOIN "CustomerProfile" p ON p.id=c."customerId" JOIN "User" u ON u.id=p."userId" WHERE c.id::text=$1`,[job.operationId]);
 if(!row||!row.guestSessionId||row.originalCustomerId||!row.emailVerifiedAt||row.userStatus!=='ACTIVE')fail();
 const {group,scenario,run,c,allowed}=await scope(client,row.email);
 if(!((group==='claims'&&['email','emailexpiry'].includes(scenario))||(group==='concurrency'&&scenario==='guestclaim'))||row.customerId!==fixtureId(run,c.buyerAlias+':profile')||row.buyerEmail!==tradeEmail(run,scenario)||row.originalClaimEmail!==row.buyerEmail||payload.address!==row.buyerEmail||payload.number!==row.number||!/^[-\w]{43}$/.test(payload.secret??'')||job.dedupKey!=='order-claim:'+row.id)fail();
 if(!loadManifest)fail();
 let manifest;try{manifest=await loadManifest(run);}catch{fail();}
 if(manifest?.runId!==run||manifest.group!==group||manifest.cases?.[scenario]?.buyerAlias!==c.buyerAlias||c.aliases.some(a=>!allowed.has(manifest.items?.[a]?.sku)||manifest.items[a].id!==fixtureId(run,a)))fail();
 await checkItems(client,row.orderId,true,allowed);
}
export async function assertTradeQueue(client,crypto,{loadManifest}={}){
 const {rows}=await client.query(`SELECT kind,"operationId",payload,"dedupKey" FROM "OutboxMessage" WHERE status IN ('PENDING','PROCESSING') AND kind NOT IN ('AUTH_EMAIL')`);
 for(const job of rows){
  const {kind,operationId}=job;let payload;try{payload=crypto.open(job.payload);}catch{fail();}
  if(kind==='ORDER_ACCOUNT_CLAIM'){await claimJob(client,job,payload,loadManifest);continue;}
  const order=orderMailKinds.includes(kind)||Object.hasOwn(logisticsMailEvents,kind),fitting=kind==='FITTING_EVENT',consultation=kind==='CONSULTATION_EVENT';
  if(!order&&!fitting&&!consultation)fail();
  const table=order?'Order':fitting?'FittingRequest':'ConsultationRequest';
  const {rows:[row]}=await client.query(`SELECT id,email,number FROM "${table}" WHERE id::text=$1`,[operationId]);
  if(!row)fail();const {group,allowed}=await scope(client,row.email);
  if(order&&!['checkout','admin-orders','pickup','delivery','account','collection','claims','security','concurrency'].includes(group)||fitting&&!['fittings','account','collection','security','concurrency'].includes(group)||consultation&&!['consultations','account','security','concurrency'].includes(group))fail();
  const staff=order?(kind==='ORDER_CREATED'||logisticsMailEvents[kind]?.staff):payload.requestContext?.staff;
  if(!order&&typeof staff!=='boolean')fail();
  if(payload.address!==(staff?'staff@example.test':row.email)||payload.subject!==`Ювелирный Маркет — ${row.number}`||!String(payload.text).includes(row.number)||!job.dedupKey.startsWith(`${kind}:${operationId}`))fail();
  if(order||fitting)await checkItems(client,operationId,order,allowed);
 }
}
