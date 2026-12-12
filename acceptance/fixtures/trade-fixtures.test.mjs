import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tradeCases,tradeGroups,tradeDefinitions,tradeKey,parseTradeKey,tradeStates,tradeEmail,tradeEmailPattern} from './trade-definitions.mjs';
import {fixtureDefinitions,accountEmail} from './definitions.mjs';
import {assertTradeQueue} from '../helpers/trade-mail-guard.mjs';
const run='a'.repeat(32),other='b'.repeat(32);
test('twelve groups, 81 independent cases, 95 physical items, no baseline collisions',()=>{let n=0,cases=0;const ids=new Set(),skus=new Set(),base=fixtureDefinitions(run);for(const g of tradeGroups){const d=tradeDefinitions(run,g);assert.deepEqual(d,tradeDefinitions(run,g));n+=d.items.length;cases+=Object.keys(d.cases).length;for(const [name,c] of Object.entries(d.cases)){assert.equal(c.aliases.length,tradeCases[g][name].length);assert.deepEqual(c.aliases.map(a=>d.items.find(i=>i.alias===a).branch),[...tradeCases[g][name]]);assert.equal(accountEmail(run,c.buyerAlias),tradeEmail(run,name));}for(const i of d.items){assert.ok(!ids.has(i.id)&&!skus.has(i.sku));ids.add(i.id);skus.add(i.sku);assert.ok(i.sku.length<=120&&!base.items.some(b=>b.id===i.id||b.sku===i.sku));assert.ok(!tradeDefinitions(other,g).items.some(b=>b.id===i.id||b.sku===i.sku));assert.ok(d.products.some(p=>p.id===i.productId&&p.slug.length<=120));assert.ok(BigInt(i.priceKopecks)>0n);}}assert.equal(cases,81);assert.equal(n,95);});
test('trade markers fit schema and reject unknown groups, states, paths',()=>{for(const g of tradeGroups)for(const state of tradeStates){const key=tradeKey(run,g,state);assert.ok(key.length<=64);assert.deepEqual(parseTradeKey(key),{runId:run,group:g,state});}assert.throws(()=>tradeKey(run,'unknown','READY'));assert.throws(()=>tradeKey('../unsafe','pickup','READY'));assert.throws(()=>parseTradeKey('qa-run-v1:'+run+':READY'));assert.throws(()=>tradeDefinitions(run,'unknown'));});
test('scenario email namespaces match account aliases, never real domains',()=>{for(const group of tradeGroups)for(const name of Object.keys(tradeCases[group]))for(const guest of [true,false]){const e=tradeEmail(run,name,guest);assert.deepEqual(tradeEmailPattern.exec(e).slice(1),[name.toLowerCase(),run]);}assert.equal(tradeEmailPattern.test('user@example.com'),false);assert.throws(()=>tradeEmail(run,'../x'));});
function queue({kind='ORDER_CREATED',email=tradeEmail(run,'guest',true),state='RUNNING',group='checkout',recipient='staff@example.test',sku=tradeDefinitions(run,'checkout').items[0].sku}={}){const operationId='qa-order',number='QA-123',job={kind,operationId,payload:'encrypted',dedupKey:`${kind}:${operationId}`};return {client:{query:async sql=>({rows:sql.includes('FROM "OutboxMessage"')?[job]:sql.includes('FROM infrastructure_markers')?[{key:tradeKey(run,group,state)}]:sql.includes('JOIN "Item"')?[{sku}]:[{id:operationId,email,number}]})},crypto:{open:()=>({address:recipient,subject:'Ювелирный Маркет — '+number,text:'Заказ '+number})}};}
test('mail guard accepts matching local scenario and rejects unsafe queue rows',async()=>{const good=queue();await assertTradeQueue(good.client,good.crypto);for(const opts of [{kind:'UNKNOWN'},{recipient:'someone@external.test'},{email:'someone@external.test'},{sku:'BASE-ITEM'},{state:'READY'},{group:'consultations'}]){const q=queue(opts);await assert.rejects(assertTradeQueue(q.client,q.crypto),/ACCEPTANCE_MAIL/);}});

test('new groups preserve legacy indices and allocate only independent test items and buyers',()=>{
 const legacy=['checkout','admin-orders','pickup','delivery','transfers','fittings','consultations'];
 assert.deepEqual(tradeGroups.slice(0,7),legacy);
 for(const [group,count] of [['account',12],['collection',5],['claims',6]]){
  const d=tradeDefinitions(run,group);assert.equal(d.items.length,count);
  const aliases=Object.values(d.cases).flatMap(c=>[c.buyerAlias,c.otherAlias]);assert.equal(new Set(aliases).size,aliases.length);assert.ok(aliases.every(a=>tradeEmailPattern.test(accountEmail(run,a))));
 }
 assert.equal(tradeDefinitions(run,'collection').items.filter(i=>i.document).length,1);
 assert.equal(tradeDefinitions(run,'claims').items.filter(i=>i.document).length,1);
});

import {fixtureId} from './definitions.mjs';
function claimQueue(overrides={}){
 const def=tradeDefinitions(run,'claims'),c=def.cases.email,email=tradeEmail(run,'email'),id='challenge',orderId='order',number='QA-123';
 const job={kind:'ORDER_ACCOUNT_CLAIM',operationId:id,payload:'encrypted',dedupKey:'order-claim:'+id,...overrides.job};
 const row={id,orderId,number,email,originalClaimEmail:email,guestSessionId:'guest',originalCustomerId:null,customerId:fixtureId(run,c.buyerAlias+':profile'),buyerEmail:email,emailVerifiedAt:new Date(),userStatus:'ACTIVE',...overrides.row};
 const payload={address:email,number,secret:'x'.repeat(43),...overrides.payload};
 const client={query:async sql=>({rows:sql.includes('FROM "OutboxMessage"')?[job]:sql.includes('FROM infrastructure_markers')?[{key:tradeKey(run,overrides.group??'claims',overrides.state??'RUNNING')}]:sql.includes('JOIN "Item"')?[{sku:overrides.sku??def.items.find(i=>i.alias===c.aliases[0]).sku}]:[row]})};
 const manifest={runId:run,group:'claims',cases:def.cases,items:Object.fromEntries(def.items.map(i=>[i.alias,i]))};
 return {client,crypto:{open:()=>payload},options:{loadManifest:async()=>overrides.manifest??manifest}};
}
test('claim queue requires scenario ownership, immutable original email, correct dedup and item scope',async()=>{
 const good=claimQueue();await assertTradeQueue(good.client,good.crypto,good.options);
 for(const bad of [{row:{originalClaimEmail:'other@example.test'}},{row:{customerId:'wrong'}},{row:{guestSessionId:null}},{row:{emailVerifiedAt:null}},{payload:{address:'other@example.test'}},{payload:{number:'wrong'}},{payload:{secret:'short'}},{job:{dedupKey:'wrong'}},{state:'READY'},{group:'account'},{sku:'BASE-ITEM'},{manifest:{runId:other}}]){
  const q=claimQueue(bad);await assert.rejects(assertTradeQueue(q.client,q.crypto,q.options),/ACCEPTANCE_MAIL/);
 }
});

test('new markers preserve all ten historical group indices',()=>{assert.equal(tradeKey(run,'claims','READY'),`qa-trade-v1:${run}:9:READY`);assert.equal(tradeKey(run,'concurrency','READY'),`qa-trade-v1:${run}:10:READY`);assert.equal(tradeKey(run,'security','READY'),`qa-trade-v1:${run}:11:READY`);for(const n of ['01','12','99999999999999999999'])assert.throws(()=>parseTradeKey(`qa-trade-v1:${run}:${n}:READY`));assert.equal(tradeDefinitions(run,'concurrency').items.length,28);assert.equal(tradeDefinitions(run,'security').items.length,16);});

test('new queue scope accepts only the second synthetic buyer of the matching scenario',async()=>{const def=tradeDefinitions(run,'concurrency'),sku=def.items.find(i=>i.alias===def.cases.buyers.aliases[0]).sku;const good=queue({group:'concurrency',email:tradeEmail(run,'otherbuyers'),sku});await assertTradeQueue(good.client,good.crypto);for(const email of [tradeEmail(run,'otherbuyers',true),tradeEmail(run,'othercheckout'),tradeEmail(run,'otheroverlap')]){const bad=queue({group:'concurrency',email,sku});await assert.rejects(assertTradeQueue(bad.client,bad.crypto),/ACCEPTANCE_MAIL/);}});
