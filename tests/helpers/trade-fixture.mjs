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
