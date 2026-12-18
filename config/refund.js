import {commercePolicy,isolatedPaymentTarget} from './commerce.js';
export function refundsEnabled(env=process.env){
 try {const cfg=commercePolicy(env);return env.REFUNDS_ENABLED==='1'&&env.NODE_ENV==='test'&&process.env.NODE_ENV==='test'&&process.env.JM_TEST_DB==='1'&&cfg.COMMERCE_MODE==='qa'&&cfg.ORDERS_ENABLED&&isolatedPaymentTarget(env)==='jewelry_market_test';}catch{return false;}
}
export async function assertRefundQa(tx,env){
 if(!refundsEnabled(env))throw Object.assign(new Error('Возвраты отключены вне QA.'),{status:503});
 const [r]=await tx.$queryRaw`SELECT fulfillment_qa_target() AS allowed`;
 if(!r?.allowed)throw Object.assign(new Error('Возвраты отключены вне QA.'),{status:503});
}
