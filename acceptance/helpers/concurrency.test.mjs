import {test} from 'node:test';
import assert from 'node:assert/strict';
import {race,assertStatuses,successful} from './concurrency.mjs';
test('race launches all participants before either is allowed to finish',async()=>{let entered=0,release;const gate=new Promise(r=>release=r);const fn=async()=>{if(++entered===2)release();await gate;return {status:200};};const r=await race(fn,fn);assert.equal(entered,2);assertStatuses(r,[[200,200]]);assert.equal(successful(r).length,2);});
test('race waits for all commands even if one rejects',async()=>{let completed=false;await assert.rejects(race(async()=>{throw new Error('secret');},async()=>{await new Promise(r=>setTimeout(r,10));completed=true;}),/all participants settled/);assert.equal(completed,true);});
test('race does not accept server errors or incorrect multiplicity',()=>{assert.throws(()=>assertStatuses([{status:201},{status:500}],[[201,409]]));assert.throws(()=>assertStatuses([{status:201},{status:201}],[[201,409]]));});
