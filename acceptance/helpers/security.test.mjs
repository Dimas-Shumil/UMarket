import {test} from 'node:test';
import assert from 'node:assert/strict';
import {denial,rejectLeaked} from './security.mjs';
const mock=(status,text)=>({request:{fetch:async()=>({status:()=>status,text:async()=>text})}});
test('deny checks exact status, including rejection of 500',async()=>{await denial(mock(404,'not found'),'/api/account/orders/test',404);await assert.rejects(denial(mock(500,'error'),'/api/account/orders/test',404),/expected=404 actual=500/);});
test('deny does not allow sensitive errors or report the sensitive content',async()=>{await assert.rejects(denial(mock(404,'passwordHash: secret'),'/api/account/orders/test',404),/sensitive error response/);assert.throws(()=>rejectLeaked('private QA marker',['private QA marker']),/protected data/);});
