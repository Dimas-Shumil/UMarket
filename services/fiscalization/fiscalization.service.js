import {randomUUID} from 'node:crypto';
import {assertFiscalDatabase} from '../../config/fiscalization.js';
import {fiscalItems} from './fiscal-items.js';
import {fingerprint,mockRequest,scenarios} from './fiscal-policy.js';
export const txOptions={isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000};
export async function transition(tx,op,status,reason){
 const version=op.version+1;
 await tx.fiscalEvent.create({data:{id:randomUUID(),operationId:op.id,version,previousStatus:op.status,status,reason}});
 return tx.fiscalOperation.update({where:{id:op.id},data:{status,version}});
}
export async function createFiscalOperation(db,env,paymentId,scenario='success'){
 if(!scenarios.includes(scenario))throw new Error('Invalid fiscal mock scenario');
 return db.$transaction(async tx=>{
  await assertFiscalDatabase(tx,env);
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id=${paymentId}::uuid FOR UPDATE`;
  const payment=await tx.payment.findUniqueOrThrow({where:{id:paymentId},include:{items:true}});
  if(payment.status!=='SUCCEEDED'||!(payment.provider==='FAKE'||payment.provider==='YOOKASSA'&&payment.providerTest===true))throw new Error('Confirmed QA payment required');
  const event=await tx.paymentEvent.findUniqueOrThrow({where:{paymentId_version:{paymentId,version:payment.version}}});
  if(event.status!=='SUCCEEDED'||event.source!=='PROVIDER'||event.reason!=='PROVIDER_RESULT')throw new Error('Confirmed QA event required');
  const prior=await tx.fiscalOperation.findFirst({where:{paymentId,purpose:'MOCK_PAYMENT',scope:'ORDER'}});
  if(prior){if(prior.scenario!==scenario)throw new Error('Fiscal scenario conflict');return prior;}
  const lines=fiscalItems(payment),request=mockRequest(payment,lines),id=randomUUID();
  const op=await tx.fiscalOperation.create({data:{id,paymentId,sourceEventId:event.id,purpose:'MOCK_PAYMENT',scope:'ORDER',provider:'MOCK',test:true,configVersion:1,scenario,currency:payment.currency,amountKopecks:payment.amountKopecks,request,fingerprint:fingerprint(request)}});
  await tx.fiscalItem.createMany({data:lines.map(l=>({...l,id:randomUUID(),operationId:id}))});
  await tx.fiscalEvent.create({data:{id:randomUUID(),operationId:id,version:1,status:'CREATED',reason:'CREATED'}});
  await tx.fiscalSyncJob.create({data:{operationId:id}});
  return op;
 },txOptions);
}
export async function discoverFiscalOperations(db,env,batch){
 const ids=await db.$transaction(async tx=>{
  await assertFiscalDatabase(tx,env);
  return tx.$queryRaw`SELECT p.id FROM "Payment" p WHERE p.status='SUCCEEDED' AND (p.provider='FAKE' OR (p.provider='YOOKASSA' AND p."providerTest" IS TRUE))
   AND NOT EXISTS(SELECT 1 FROM "FiscalOperation" f WHERE f."paymentId"=p.id AND f.purpose='MOCK_PAYMENT' AND f.scope='ORDER')
   ORDER BY p.id LIMIT ${batch}`;
 },txOptions);
 let created=0;
 for(const {id} of ids){try{await createFiscalOperation(db,env,id);created++;}catch(e){// A concurrent explicit scenario is not replaced.
   const exists=await db.$transaction(async tx=>{await assertFiscalDatabase(tx,env);return tx.fiscalOperation.count({where:{paymentId:id}});},txOptions);
   if(!exists)throw e;
 }}
 return created;
}
