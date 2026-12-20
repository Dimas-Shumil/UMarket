import {isolatedPaymentTarget} from './commerce.js';
export function financialQa(env){
 return env.NODE_ENV==='test'&&process.env.NODE_ENV==='test'&&process.env.JM_TEST_DB==='1'&&env.COMMERCE_MODE==='qa'&&isolatedPaymentTarget(env)==='jewelry_market_test';
}
export async function assertFinancialQa(tx,env){
 if(!financialQa(env))throw Object.assign(new Error('Финансовая диагностика доступна только в изолированном QA.'),{status:503});
 const [r]=await tx.$queryRaw`SELECT fulfillment_qa_target() AS allowed`;
 if(!r?.allowed)throw Object.assign(new Error('Финансовая диагностика недоступна.'),{status:503});
}
