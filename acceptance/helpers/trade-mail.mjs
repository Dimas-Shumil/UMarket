import {withDatabase} from './database.mjs';
import {tradeMessages} from './mailpit.mjs';
import {poll} from './polling.mjs';
import {logisticsMailEvents} from '../../services/order-notification.service.js';
const orderText={ORDER_CREATED:'Поступил новый заказ.',ORDER_CONFIRMED:'Наличие изделий подтверждено.',ORDER_READY_FOR_PICKUP:'Заказ готов к получению',ORDER_CANCELLED:'Заказ отменён.'};
const requestText={CREATE:'Заявка зарегистрирована.',CONFIRM:'Наличие подтверждено.',SCHEDULE:'Время посещения согласовано.',CANCEL:'Заявка закрыта.',EXPIRE:'Срок заявки истёк.',ASSIGN:'Назначен ответственный сотрудник.',TRANSFER_RECEIVED:'Изделие поступило в филиал.',TRANSFER_DISPATCH:'Изделие перемещается.'};
// Reject missing request versions instead of polling for a key containing undefined.
export function requestMailKey(kind,id,event,version,staff){
 if(!Number.isSafeInteger(version)||version<1)throw new Error('QA invalid trade mail version');
 return `${kind}:${id}:${event}:${version}:${staff}`;
}
export async function tradeMail(qa,row,kind,{staff=false,event,version,quoteId,count=1}={}){const request=kind==='FITTING_EVENT'||kind==='CONSULTATION_EVENT';const text=request?requestText[event]:orderText[kind]??logisticsMailEvents[kind]?.text;if(!text)throw new Error('QA unknown trade mail event');const recipient=staff?'staff@example.test':row.mailEmail??qa.guestEmail;const dedup=request?requestMailKey(kind,row.id,event,version??row.version,staff):quoteId?`${kind}:${row.id}:${quoteId}`:`${kind}:${row.id}`;await poll(async()=>{const jobs=await withDatabase(async db=>(await db.query(`SELECT status,"lastErrorCode" FROM "OutboxMessage" WHERE kind=$1 AND "operationId"=$2 AND "dedupKey"=$3`,[kind,row.id,dedup])).rows);if(jobs.length>1||jobs[0]?.status==='FAILED')throw new Error('QA trade mail terminal failure');return jobs[0]?.status==='SENT';},{timeout:45000,label:'trade outbox'});return poll(async()=>{const messages=await tradeMessages(recipient,row.number,text);if(messages.length>count)throw new Error('QA unexpected duplicate trade mail');return messages.length===count?true:null;},{timeout:30000,label:'trade Mailpit message'});}
