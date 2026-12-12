import {test} from 'node:test';
import assert from 'node:assert/strict';
import {safeRow,renderReport,globalErrorCategory} from './safe-reporter.mjs';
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


test('global runner error categories never export raw diagnostic payloads',()=>{
 const secret='Qa!SECRET_TEST_ONLY_867';
 assert.equal(globalErrorCategory({message:'First argument must use the object destructuring pattern: '+secret}),'FIXTURE_SIGNATURE');
 assert.equal(globalErrorCategory({message:'No tests found '+secret}),'NO_TESTS_FOUND');
 assert.equal(globalErrorCategory({message:'Cannot find package '+secret}),'MODULE_LOAD');
 assert.equal(globalErrorCategory({message:secret}),'RUNNER_ERROR');
 assert.equal(globalErrorCategory(undefined),'RUNNER_ERROR');
});

test('request failure detail is exported only through fixed vocabularies',()=>{
 const row=message=>safeRow({title:'UI:HOME'},{status:'failed',duration:1,error:{message,location:{file:'/local/browser-health.mjs',line:9}}});
 assert.equal(row('QA_UI REQUEST_FAILED kind=IMAGE code=ERR_ABORTED target=SITE_IMAGES').failure,'browser-health.mjs:9 [UI REQUEST_FAILED kind=IMAGE code=ERR_ABORTED target=SITE_IMAGES]');
 for(const message of ['QA_UI REQUEST_FAILED kind=SECRET code=ERR_ABORTED target=SITE_IMAGES','QA_UI REQUEST_FAILED kind=IMAGE code=SECRET target=SITE_IMAGES','QA_UI REQUEST_FAILED kind=IMAGE code=ERR_ABORTED target=SECRET','QA_UI REQUEST_FAILED kind=IMAGE code=ERR_ABORTED target=SITE_IMAGES SECRET'])assert.ok(!JSON.stringify(row(message)).includes('SECRET'));
});


test('contrast diagnostics expose only fixed route names',()=>{
 const row=message=>safeRow({title:'UI:A11Y_CONTRAST'},{status:'failed',duration:1,error:{message,location:{file:'/local/accessibility.spec.mjs',line:22}}});
 for(const route of ['LOGIN','DELIVERY','CATALOG'])assert.equal(row('QA_UI CONTRAST_COVERAGE route='+route).failure,'accessibility.spec.mjs:22 [UI CONTRAST_COVERAGE route='+route+']');
 assert.ok(!JSON.stringify(row('QA_UI CONTRAST route=SECRET')).includes('SECRET'));
 assert.ok(!JSON.stringify(row('QA_UI CONTRAST route=LOGIN\nSECRET')).includes('SECRET'));
});


test('browser diagnostics expose only allowlisted route and viewport step labels',()=>{
 const row=title=>safeRow({title:'UI:BROWSER_POPULATED_MOCK'},{status:'failed',duration:1,error:{message:'QA_UI DOCUMENT_OVERFLOW',location:{file:'/local/ui-context.mjs',line:30}},steps:[{title,error:{message:'SECRET'}}]});
 assert.equal(row('BROWSER_ROUTE_CART_360').failure,'ui-context.mjs:30 [UI DOCUMENT_OVERFLOW] [route: CART, viewport: 360]');
 for(const title of ['BROWSER_ROUTE_CART_360 SECRET','BROWSER_ROUTE_SECRET_360','BROWSER_ROUTE_CART_999','BROWSER_ROUTE_ACCOUNT_ORDER_DETAIL_360\nSECRET'])assert.equal(row(title).failure,'ui-context.mjs:30 [UI DOCUMENT_OVERFLOW]');
});
