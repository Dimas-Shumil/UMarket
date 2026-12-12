import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {publicRoutes,adminRoutes,accountRoutes,viewports,uiCaseNames,routePath} from './ui-matrix.mjs';
import {validNode,validE2e,e2eSummary,mergeNodeReports,expectedE2e,renderSummary} from './reporters/acceptance-report.mjs';
import {safeNodeRow} from './reporters/safe-node-reporter.mjs';
import {contrastRatio} from './helpers/accessibility.mjs';
import {browserHealth,classifyResponse,requestFailureDetails} from './helpers/browser-health.mjs';
import {compareHistory,integrityCounts} from './helpers/integrity.mjs';
const base='http://127.0.0.1:3001';
test('08.6.7: matrix includes all required widths and unique case ids',()=>{const rows=[...publicRoutes,...adminRoutes,...accountRoutes];const ids=Object.values(uiCaseNames).flat();assert.equal(new Set(ids).size,ids.length);assert.equal(ids.length,70);assert.ok(rows.every(r=>r.widths.every(w=>viewports[w])));assert.deepEqual([...new Set(rows.flatMap(r=>r.widths))].sort((a,b)=>a-b),[360,390,768,1280,1440,1920]);assert.equal(routePath({path:'@product'},{items:{a:{slug:'fixture',sku:'A B'}}}),'/product/fixture?item=A%20B');});
test('08.6.7: expected regression retains 108 legacy E2E and all UI cases',()=>{assert.equal(expectedE2e.filter(p=>!p.caseName).reduce((n,p)=>n+p.count,0),108);assert.equal(expectedE2e.reduce((n,p)=>n+p.count,0),178);assert.equal(e2eSummary(new Map()).coverage.reduce((n,r)=>n+r.viewports.length,0),229);assert.equal(e2eSummary(new Map()).complete,false);});
test('08.6.7: viewport omission, duplication and failure are not PASS',()=>{const plan=expectedE2e.find(p=>p.caseName==='HOME');const row={title:'UI:HOME',status:'passed',duration:1,viewports:publicRoutes[0].widths.map(width=>({width,status:'passed'}))};const report={group:plan.name,status:'passed',globalErrors:0,tests:[row]};assert.ok(validE2e(report,plan));assert.equal(validE2e({...report,tests:[{...row,viewports:row.viewports.slice(1)}]},plan),false);assert.equal(validE2e({...report,tests:[{...row,viewports:[...row.viewports.slice(1),row.viewports[1]]}]},plan),false);assert.equal(validE2e({...report,globalErrors:1},plan),false);});
test('08.6.7: Node reporter exports no raw name, secrets, errors or output',()=>{const secret='private-token-SECRET';const row=safeNodeRow({type:'test:fail',data:{name:secret,file:resolve('tests/health.test.mjs'),line:3,details:{duration_ms:4,error:{message:secret}},stdout:secret}});assert.equal(row.status,'failed');assert.ok(!JSON.stringify(row).includes(secret));assert.equal(safeNodeRow({type:'test:stdout',data:{message:secret}}),null);});
test('08.6.7: unexpected skip and count mismatch fail report validation',()=>{const row={id:'a'.repeat(24),source:'tests/health.test.mjs',line:1,status:'passed',duration:1};const report={schemaVersion:1,success:true,rows:[row],counts:{tests:1,passed:1,failed:0,cancelled:0,skipped:0,todo:0}};assert.ok(validNode(report));assert.equal(validNode({...report,counts:{...report.counts,tests:2}}),false);assert.equal(validNode({...report,rows:[{...row,status:'skipped'}],counts:{...report.counts,passed:0,skipped:1}}),false);});
test('08.6.7: merge conditional DB skip with actual integration result',()=>{const id='a'.repeat(24);assert.deepEqual(mergeNodeReports([{rows:[{id,status:'skipped'}]},{rows:[{id,status:'passed'}]}]),{unique:1,passed:1,skipped:0,failed:0,duplicates:1});});
test('08.6.7: expected resource errors are exact, external response fails',()=>{const expected=[{path:'/api/catalog',status:503}];assert.equal(classifyResponse(base+'/api/catalog?q=x',503,expected),null);assert.equal(classifyResponse(base+'/api/catalog',404,expected),'HTTP_404');assert.equal(classifyResponse(base+'/other',503,expected),'HTTP_503');assert.equal(classifyResponse('https://example.test/a',200),'EXTERNAL_RESPONSE');});
test('08.6.7: solid contrast ratio handles black, white and identical pairs',()=>{assert.equal(contrastRatio([0,0,0],[255,255,255]),21);assert.equal(contrastRatio([125,125,125],[125,125,125]),1);assert.ok(contrastRatio([120,120,120],[255,255,255])<4.5);});
test('08.6.7: integrity permits new history but rejects changed prior identity',()=>{const a={bases:new Map([['base','READY']]),trades:new Map([['t',{group:'checkout',state:'COMPLETED'}]]),history:new Map([['Item',new Map([['i','hash']])]])};const b={...a,history:new Map([['Item',new Map([['i','hash'],['i2','new']])]])};assert.doesNotThrow(()=>compareHistory(a,b));assert.equal(integrityCounts(b).items,2);assert.throws(()=>compareHistory(a,{...b,history:new Map()}),/historical record changed/);assert.throws(()=>compareHistory(a,{...b,bases:new Map()}),/base history changed/);});
test('08.6.7: summary escapes HTML and clearly marks incomplete execution',()=>{const html=renderSummary({status:'BLOCKED',runId:'<script>',startedAt:'2026-01-01',commit:null,environment:{node:'24'},groups:[],node:{passed:0,unique:0,skipped:0},e2e:e2eSummary(new Map()),limitations:['<img>']});assert.ok(!html.includes('<script>'));assert.ok(html.includes('&lt;script&gt;'));assert.ok(html.includes('BLOCKED'));assert.ok(html.includes('0/178'));});

test('08.6.7: failed requests retain only safe type, error code and target family',()=>{
 const req=(url,kind,errorText)=>({url:()=>url,resourceType:()=>kind,failure:()=>({errorText})});
 const secret='secret-token-867';
 assert.deepEqual(requestFailureDetails(req(base+'/site/images/hero/new-1672.webp?token='+secret,'image','net::ERR_ABORTED')),{kind:'IMAGE',code:'ERR_ABORTED',target:'SITE_IMAGES'});
 assert.deepEqual(requestFailureDetails(req(base+'/api/catalog/'+secret,'fetch','net::'+secret)),{kind:'FETCH',code:'UNKNOWN',target:'API_CATALOG'});
 const handlers=new Map(),page={on:(e,f)=>handlers.set(e,f),off:e=>handlers.delete(e)};
 const health=browserHealth(page);handlers.get('requestfailed')(req(base+'/site/images/'+secret,'image','net::ERR_ABORTED'));
 assert.throws(()=>health.assert(),{message:'QA_UI REQUEST_FAILED kind=IMAGE code=ERR_ABORTED target=SITE_IMAGES'});health.dispose();assert.equal(handlers.size,0);
 const expected=browserHealth(page);handlers.get('requestfailed')(req(base+'/api/catalog','fetch','net::ERR_ABORTED'));assert.doesNotThrow(()=>expected.assert());expected.dispose();
});


test('08.6.7: responsive viewports isolate documents, retain request checks and always close pages',async()=>{
 const {withViewportPage}=await import('./helpers/viewport-page.mjs');
 const pages=[];
 const context={async newPage(){
  const handlers=new Map(),events=[];
  const page={handlers,events,async setViewportSize(size){events.push(['viewport',size]);assert.equal(handlers.size,0);},on(e,f){handlers.set(e,f);},off(e){handlers.delete(e);},async close(){assert.equal(handlers.size,0);events.push('closed');}};
  pages.push(page);return page;
 }};
 const aborted={url:()=>base+'/site/images/hero/new-mobile.webp',resourceType:()=> 'image',failure:()=>({errorText:'net::ERR_ABORTED'})};
 for(const width of [768,390])await withViewportPage(context,{width,height:844},async page=>{
  assert.equal(page.handlers.size,4);assert.equal(page.events[0][1].width,width);page.events.push('checked');
 });
 assert.notEqual(pages[0],pages[1]);assert.ok(pages.every(p=>p.events.at(-1)==='closed'));
 await assert.rejects(withViewportPage(context,{width:390,height:844},async page=>page.handlers.get('requestfailed')(aborted)),{message:'QA_UI REQUEST_FAILED kind=IMAGE code=ERR_ABORTED target=SITE_IMAGES'});
 assert.equal(pages[2].events.at(-1),'closed');
 await assert.rejects(withViewportPage(context,{width:360,height:640},async()=>{throw new Error('test failure');}),/test failure/);
 assert.equal(pages[3].events.at(-1),'closed');
});


test('08.6.7: contrast measurement waits for opaque ready page and does not suppress readiness errors',async()=>{
 const {solidTextPairs}=await import('./helpers/accessibility.mjs');
 const events=[];
 const page={async waitForFunction(fn,arg,options){assert.equal(typeof fn,'function');assert.equal(options.timeout,10000);events.push('ready');},async evaluate(){assert.deepEqual(events,['ready']);return [{fg:[0,0,0],bg:[255,255,255],min:4.5}];}};
 assert.equal((await solidTextPairs(page)).length,1);
 await assert.rejects(solidTextPairs({...page,async waitForFunction(){throw new Error('not ready');},async evaluate(){assert.fail('measurement must not run');}}),/not ready/);
});
