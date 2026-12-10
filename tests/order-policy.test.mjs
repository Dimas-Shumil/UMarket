import {test} from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { confirmationDeadline, signQuote, readQuote, orderPurpose, ownerKey, jsonSafe } from '../services/order-policy.js';
const d=s=>new Date('1970-01-01T'+s+':00Z');
const hours=(weekday,opensAt='10:00',closesAt='20:00')=>({weekday,opensAt:d(opensAt),closesAt:d(closesAt)});
const all=Array.from({length:7},(_,i)=>hours(i+1));
const branch=(timezone='Asia/Krasnoyarsk',h=all)=>({timezone,hours:h});
test('08.1 confirmation: local working minutes, overnight, closing and independent branch schedules',()=>{
 const at=s=>new Date(s);
 assert.equal(confirmationDeadline(at('2026-12-10T03:00:00Z'),[branch()],30).toISOString(),'2026-12-10T03:30:00.000Z');
 assert.equal(confirmationDeadline(at('2026-12-10T12:45:00Z'),[branch()],30).toISOString(),'2026-12-11T03:15:00.000Z');
 assert.equal(confirmationDeadline(at('2026-12-10T14:00:00Z'),[branch()],30).toISOString(),'2026-12-11T03:30:00.000Z');
 assert.equal(confirmationDeadline(at('2026-12-10T03:00:00Z'),[branch(),branch('Europe/Moscow')],30).toISOString(),'2026-12-10T07:30:00.000Z');
 assert.equal(confirmationDeadline(at('2026-12-10T03:00:35Z'),[branch()],30).toISOString(),'2026-12-10T03:30:35.000Z');
 assert.equal(confirmationDeadline(at('2026-12-11T13:00:00Z'),[branch('Asia/Krasnoyarsk',[hours(1)])],30).toISOString(),'2026-12-14T03:30:00.000Z');
});
test('08.1 confirmation: fails closed without hours, invalid timezone or >72h',()=>{
 const at=new Date('2026-12-10T03:00:00Z');
 for(const b of [branch('Asia/Krasnoyarsk',[]),branch('Invalid/Zone'),branch('Asia/Krasnoyarsk',[hours(1)])])assert.equal(confirmationDeadline(at,[b],30),null);
 assert.equal(confirmationDeadline(at,[],30),null);
});
test('08.1 quote HMAC detects tampering and binds owner; amounts keep integer precision',()=>{
 const security={digest:(p,v)=>createHmac('sha256','test-key').update(p+'\0'+v).digest('hex')};
 const equal=(a,b)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
 const claims={owner:ownerKey(security,{guestSessionId:'a'}),total:'9007199254740993',expiresAt:123};
 const token=signQuote(security,claims);assert.deepEqual(readQuote(security,token,equal),claims);assert.equal(readQuote(security,token.replace(/^./,token[0]==='a'?'b':'a'),equal),null);
 assert.notEqual(claims.owner,ownerKey(security,{customerId:'a'}));assert.equal(jsonSafe({price:9007199254740993n}).price,claims.total);
 assert.equal(orderPurpose('CASH'),'PICKUP');assert.equal(orderPurpose('CARD_PICKUP'),'PICKUP');assert.equal(orderPurpose('SBP'),'PURCHASE');
});
