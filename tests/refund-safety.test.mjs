import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {refundsEnabled} from '../config/refund.js';
const qa={NODE_ENV:'test',REFUNDS_ENABLED:'1',COMMERCE_MODE:'qa',PAYMENT_MODE:'fake',ORDERS_ENABLED:true,TEST_DATABASE_URL:'postgresql://qa:qa@127.0.0.1/jewelry_market_test',APP_URL:'http://localhost:3000'};
test('refund runtime fails closed',()=>{
 const before={NODE_ENV:process.env.NODE_ENV,JM_TEST_DB:process.env.JM_TEST_DB};
 try{process.env.NODE_ENV='test';process.env.JM_TEST_DB='1';assert.equal(refundsEnabled(qa),true);
 for(const env of [{...qa,REFUNDS_ENABLED:'0'},{...qa,NODE_ENV:'production'},{...qa,TEST_DATABASE_URL:'postgresql://qa:qa@remote/jewelry_market_test'},{...qa,TEST_DATABASE_URL:'postgresql://qa:qa@localhost/jewelry_market'}])assert.equal(refundsEnabled(env),false);
 delete process.env.JM_TEST_DB;assert.equal(refundsEnabled(qa),false);
 }finally{for(const [k,v] of Object.entries(before))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
test('refund routes require employee and csrf; runtime does not select YooKassa adapter',async()=>{
 const routes=await readFile(new URL('../routes/refunds.routes.js',import.meta.url),'utf8');assert.match(routes,/auth,csrf/);assert.doesNotMatch(routes,/syncYooKassaRefund|queueRefundHint/);
 const source=await readFile(new URL('../server.js',import.meta.url),'utf8');assert.doesNotMatch(source,/createYooKassaRefundProvider/);
});
test('migration is additive and uses the order lock, deferred budget and immutable history',async()=>{
 const sql=await readFile(new URL('../prisma/migrations/20261219090600_refunds/migration.sql',import.meta.url),'utf8');
 assert.match(sql,/FOR UPDATE OF o/);assert.match(sql,/DEFERRABLE INITIALLY DEFERRED/);
 assert.match(sql,/refund_fulfillment_block/);assert.match(sql,/refund_job_consistency/);
 for(const table of ['Refund','RefundItem','RefundEvent','RefundCommand'])assert.match(sql,new RegExp('BEFORE UPDATE OR DELETE ON "'+table+'"'));
 assert.doesNotMatch(sql,/DROP TABLE|DROP TRIGGER|TRUNCATE|UPDATE "Payment"|UPDATE "Reservation"|UPDATE "Item"/i);
});
