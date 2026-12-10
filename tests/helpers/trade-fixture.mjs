import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { sellInTransaction } from '../../services/offline-sale.service.js';
// Only use in test DB or a rollback-only fixture transaction.
export async function sellFixture(tx, where, actor) {
  assert.equal(process.env.NODE_ENV,'test');
  if(!actor){const email=randomUUID()+'@fixture.test';actor=(await tx.user.create({data:{email,emailKey:email,status:'ACTIVE',passwordHash:'test',employee:{create:{role:'OWNER'}}},include:{employee:true}})).employee;}
  let item=await tx.item.findUniqueOrThrow({where});
  if(!item.priceKopecks)item=await tx.item.update({where:{id:item.id},data:{priceKopecks:100n}});
  const settings=await tx.salesSettings.findUniqueOrThrow({where:{id:1}}),price=item.priceKopecks.toString();
  const outcome=await sellInTransaction(tx,actor,{itemId:item.id,operationId:randomUUID(),version:item.version,settingsVersion:settings.version,expectedBaseKopecks:price,expectedCatalogKopecks:price,expectedTotalKopecks:price,discountMode:'percent',discountValue:'0',discountReason:'',paymentMethod:'CASH'});
  assert.equal(outcome.status,201,JSON.stringify(outcome));return outcome.result;
}

// Real transfer, never simulate IN_TRANSIT by editing Item directly.
export async function transitFixture(tx,where,destinationBranchId,actor){
  assert.equal(process.env.NODE_ENV,'test');
  const {createTransferInTransaction,changeTransferInTransaction}=await import('../../services/transfer.service.js');
  if(!actor){const email=randomUUID()+'@transfer-fixture.test';actor=(await tx.user.create({data:{email,emailKey:email,status:'ACTIVE',passwordHash:'test',employee:{create:{role:'OWNER'}}},include:{employee:true}})).employee;}
  const item=await tx.item.findUniqueOrThrow({where});
  let outcome=await createTransferInTransaction(tx,actor,{operationId:randomUUID(),itemId:item.id,version:item.version,destinationBranchId,purpose:'STOCK',reason:'Тест перемещения',expectedArrivalAt:new Date(Date.now()+86400000).toISOString()});
  assert.equal(outcome.status,201,JSON.stringify(outcome));
  for(const command of ['confirm','dispatch']){outcome=await changeTransferInTransaction(tx,actor,outcome.result.id,command,{operationId:randomUUID(),version:outcome.result.version});assert.equal(outcome.status,200,JSON.stringify(outcome));}
  return {transfer:outcome.result,actor,item};
}
export async function receiveFixture(tx,{transfer,actor,item}){
  const {changeTransferInTransaction}=await import('../../services/transfer.service.js');
  const outcome=await changeTransferInTransaction(tx,actor,transfer.id,'receive',{operationId:randomUUID(),version:transfer.version,damaged:false,sku:item.sku,uin:item.uin??null});assert.equal(outcome.status,200,JSON.stringify(outcome));return outcome.result;
}
