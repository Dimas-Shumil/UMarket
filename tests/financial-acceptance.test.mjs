import test from 'node:test';
import assert from 'node:assert/strict';
import {safe404} from '../lib/financial-qa-diagnostics.js';
import {commercePolicy} from '../config/commerce.js';
import {financialQa} from '../config/financial.js';

test('09.8: diagnostics expose only fixed categories, never path identifiers',()=>{
 const id='00000000-0000-4000-8000-000000000001';
 assert.deepEqual(safe404('GET','/api/admin/finances/payments/'+id),{method:'GET',target:'/api/admin/finances/payments/:id',status:404});
 assert.equal(safe404('GET','/site/images/private@example.test').target,'/site/images/');
 assert.equal(safe404('SECRET','/private/token').target,'OTHER');
 assert.equal(safe404('SECRET','/private/token').method,'OTHER');
});
test('09.8: financial runtime refuses real provider and production fake',()=>{
 assert.throws(()=>commercePolicy({NODE_ENV:'production',PAYMENT_MODE:'fake'}));
 assert.throws(()=>commercePolicy({NODE_ENV:'development',PAYMENT_MODE:'yookassa'}));
 assert.throws(()=>commercePolicy({NODE_ENV:'test',PAYMENT_MODE:'fake',TEST_DATABASE_URL:'postgresql://qa@127.0.0.1/jewelry_market'}));
 assert.equal(financialQa({NODE_ENV:'production',COMMERCE_MODE:'qa'}),false);
});
