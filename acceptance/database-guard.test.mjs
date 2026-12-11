import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertOtherDatabasesBlocked } from './database-guard.mjs';
const url='postgresql://jewelry_market_acceptance:fake@127.0.0.1:5432/jewelry_market_acceptance';
const client={query:async()=>({rows:[{datname:'jewelry_market',can_connect:true},{datname:'jewelry_market_test',can_connect:true}]})};
function probe(code){return address=>({connect:async()=>{assert.equal(new URL(address).hostname,'127.0.0.1');if(code)throw Object.assign(new Error('secret not for output'),{code});},end:async()=>{}});}
test('PUBLIC CONNECT alone does not bypass specific pg_hba rejection',async()=>{await assertOtherDatabasesBlocked(client,url,probe('28000'));});
test('effective connection to any other database blocks acceptance',async()=>{await assert.rejects(assertOtherDatabasesBlocked(client,url,probe()),/не изолирована/);});
test('ACL refusal accepted, network failure or password failure is inconclusive',async()=>{await assertOtherDatabasesBlocked(client,url,probe('42501'));for(const code of ['ECONNREFUSED','28P01'])await assert.rejects(assertOtherDatabasesBlocked(client,url,probe(code)),/не удалось подтвердить запрет/);});
