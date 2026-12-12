import {test} from 'node:test';
import assert from 'node:assert/strict';
import {safeRow,renderReport} from './safe-reporter.mjs';
test('report never exports error payloads, logs, attachments, traces, URLs or step values',()=>{const secret='Qa!SECRET_TEST_ONLY_123456';const row=safeRow({title:'REG: static case',location:{file:'/local/customer-registration.spec.mjs',line:15},annotations:[{description:secret}]},{status:'failed',duration:123.9,error:{message:secret,stack:secret,location:{file:'/local/auth.mjs',line:33}},stdout:[secret],stderr:[secret],steps:[{title:secret}],attachments:[{body:Buffer.from(secret)}]});assert.equal(row.failure,'auth.mjs:33');assert.equal(row.duration,124);assert.ok(!JSON.stringify(row).includes(secret));assert.ok(!renderReport('auth','failed',[row]).includes(secret));assert.ok(renderReport('auth','failed',[row]).includes('REG: static case'));});
test('HTML escaping and no absolute paths',()=>{const row=safeRow({title:'<script>bad</script>',location:{file:'/private/auth.mjs',line:2}},{status:'passed',duration:3});const html=renderReport('auth','passed',[row]);assert.ok(html.includes('&lt;script&gt;'));assert.ok(!html.includes('/private/'));});

test('safe diagnostic categories and fallback source never expose raw errors',()=>{
 const secret='Qa!SECRET_TEST_ONLY_987';
 const row=safeRow({title:'REG: static case',location:{file:'/local/customer-registration.spec.mjs',line:15}},{status:'failed',duration:5,error:{message:'strict mode violation '+secret,stack:'Error: '+secret+'\n    at register (C:\\private\\acceptance\\helpers\\auth.mjs:25:7)'}});
 assert.equal(row.failure,'auth.mjs:25 [LOCATOR_AMBIGUOUS]');
 assert.ok(!JSON.stringify(row).includes(secret));assert.ok(!JSON.stringify(row).includes('private'));
 assert.equal(safeRow({title:'case'},{status:'failed',duration:2,error:{message:'QA timeout: new Mailpit message '+secret}}).failure,'see source; sensitive diagnostics omitted [MAIL_WAIT_TIMEOUT]');
});


test('safe HTTP diagnostics allow only fixed check names and status codes',()=>{
 const base={title:'STAFF: static case'};
 const row=message=>safeRow(base,{status:'failed',duration:1,error:{message,stack:'Error\n    at fresh (C:\\private\\acceptance\\helpers\\auth.mjs:32:1)\n    at test (C:\\private\\acceptance\\specs\\staff-auth.spec.mjs:24:2)'}});
 assert.equal(row('QA_HTTP STAFF_ME expected=200 actual=429').failure,'staff-auth.spec.mjs:24 [HTTP STAFF_ME expected=200 actual=429]');
 assert.ok(!row('QA_HTTP STAFF_ME expected=200 actual=429 SECRET').failure.includes('SECRET'));
 assert.ok(!row('QA_HTTP SECRET expected=200 actual=429').failure.includes('SECRET'));
});

test('checkout diagnostics export only allowlisted stages and HTTP statuses',()=>{
 const row=message=>safeRow({title:'TRADE:guest static case'},{status:'failed',duration:1,error:{message,location:{file:'/local/orders.mjs',line:4},cause:{message:'SECRET'}}});
 assert.equal(row('QA_CHECKOUT QUOTE_CONFIRM_LABEL').failure,'orders.mjs:4 [CHECKOUT QUOTE_CONFIRM_LABEL]');
 assert.equal(row('QA_HTTP CHECKOUT_QUOTE expected=200 actual=409').failure,'orders.mjs:4 [HTTP CHECKOUT_QUOTE expected=200 actual=409]');
 assert.ok(!JSON.stringify(row('QA_CHECKOUT SECRET')).includes('SECRET'));
 assert.ok(!JSON.stringify(row('QA_CHECKOUT QUOTE_CONFIRM_LABEL')).includes('SECRET'));
});


test('fitting diagnostics export only allowlisted stages and HTTP statuses',()=>{
 const row=message=>safeRow({title:'TRADE:cancel static case'},{status:'failed',duration:1,error:{message,location:{file:'/local/fittings.spec.mjs',line:9},cause:{message:'SECRET'}}});
 for(const stage of ['FORM_FIELDS','RESULT','CREATE_MAIL_STAFF','CANCEL_DATABASE'])assert.equal(row('QA_FITTING '+stage).failure,'fittings.spec.mjs:9 [FITTING '+stage+']');
 assert.equal(row('QA_HTTP FITTING_SUBMIT expected=201 actual=409').failure,'fittings.spec.mjs:9 [HTTP FITTING_SUBMIT expected=201 actual=409]');
 assert.equal(row('QA_HTTP FITTING_CANCEL expected=200 actual=403').failure,'fittings.spec.mjs:9 [HTTP FITTING_CANCEL expected=200 actual=403]');
 assert.ok(!JSON.stringify(row('QA_FITTING SECRET')).includes('SECRET'));
 assert.ok(!JSON.stringify(row('QA_FITTING RESULT')).includes('SECRET'));
});
