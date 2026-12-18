import {yookassaId} from './yookassa-transport.js';
import {acceptSignal} from './payment-sync-queue.js';
const events=Object.freeze({'payment.succeeded':'succeeded','payment.canceled':'canceled','payment.waiting_for_capture':'waiting_for_capture'});
export function parseWebhook(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||body.type!=='notification'||!Object.hasOwn(events,body.event)||
  !body.object||typeof body.object!=='object'||Array.isArray(body.object)||!yookassaId(body.object.id)||body.object.status!==events[body.event])throw Object.assign(new Error('Invalid webhook'),{status:400});
 return {externalId:body.object.id,eventType:body.event};
}
export function createWebhookReceiver(db,env,shopId){
 return async body=>{const signal=parseWebhook(body);await acceptSignal(db,env,shopId,signal.externalId,signal.eventType);};
}
