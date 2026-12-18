import test from 'node:test';
import assert from 'node:assert/strict';
import {fiscalConfig,assertFiscalRuntimeDisabled,requireFiscalQa,assertFiscalDatabase} from '../config/fiscalization.js';
test('disabled by default; real mode and web runtime cannot activate mock',()=>{
 assert.equal(fiscalConfig({}).enabled,false);
 assert.throws(()=>fiscalConfig({FISCALIZATION_MODE:'real',FISCALIZATION_ENABLED:'1'}));
 assert.throws(()=>assertFiscalRuntimeDisabled({FISCALIZATION_MODE:'mock',FISCALIZATION_ENABLED:'1'}));
 assert.throws(()=>fiscalConfig({FISCAL_SYNC_ENABLED:'1'}));
 assert.throws(()=>fiscalConfig({FISCAL_SYNC_CONCURRENCY:'11'}));
 assert.throws(()=>requireFiscalQa({NODE_ENV:'production'}));
});
test('mock requires actual local test database and explicit QA process flags',async()=>{
 const original={NODE_ENV:process.env.NODE_ENV,JM_TEST_DB:process.env.JM_TEST_DB};
 try{
  process.env.NODE_ENV='test';process.env.JM_TEST_DB='1';
  const env={NODE_ENV:'test',COMMERCE_MODE:'qa',DATABASE_URL:'postgresql://qa:x@127.0.0.1/jewelry_market_test',FISCALIZATION_MODE:'mock',FISCALIZATION_ENABLED:'1'};
  assert.equal(requireFiscalQa(env),'jewelry_market_test');
  for(const DATABASE_URL of ['postgresql://qa:x@127.0.0.1/jewelry_market','postgresql://qa:x@remote/jewelry_market_test'])assert.throws(()=>requireFiscalQa({...env,DATABASE_URL}));
  await assert.rejects(assertFiscalDatabase({$queryRaw:async()=>[{name:'jewelry_market',address:'127.0.0.1'}]},env));
  await assert.rejects(assertFiscalDatabase({$queryRaw:async()=>[{name:'jewelry_market_test',address:'10.0.0.1'}]},env));
  await assertFiscalDatabase({$queryRaw:async()=>[{name:'jewelry_market_test',address:'127.0.0.1'}]},env);
 }finally{for(const [k,v] of Object.entries(original))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
