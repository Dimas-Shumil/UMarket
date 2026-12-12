import { MAILPIT_URL,BASE_URL } from '../environment.mjs';
import { poll } from './polling.mjs';
export const subjects=Object.freeze({ORDER_ACCOUNT_CLAIM:'Подтверждение привязки заказа',VERIFY_EMAIL:'Подтверждение электронной почты',RESET_PASSWORD:'Восстановление пароля',STAFF_INVITATION:'Приглашение в рабочий кабинет',STAFF_RESET_PASSWORD:'Восстановление рабочего доступа'});
const routes={RESET_PASSWORD:'/reset-password',STAFF_INVITATION:'/admin/accept-invitation',STAFF_RESET_PASSWORD:'/admin/reset-password'};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const emailPattern=/^[a-z0-9-]+@example\.test$/;
async function api(path){const r=await fetch(MAILPIT_URL+'/api/v1/'+path,{redirect:'error',signal:AbortSignal.timeout(5000)});if(!r.ok)throw new Error('QA Mailpit API failure');return r.json();}
export function matches(m,email,purpose){return m.Subject===subjects[purpose]&&Array.isArray(m.To)&&m.To.length===1&&m.To[0].Address?.toLowerCase()===email;}
export async function matching(email,purpose){
  if(!emailPattern.test(email)||!Object.hasOwn(subjects,purpose))throw new Error('QA invalid mailbox filter');
  const result=[];for(let start=0;start<10000;start+=100){const q=new URLSearchParams({query:'to:'+email,start:String(start),limit:'100'});const page=await api('search?'+q);if(!Array.isArray(page.messages))throw new Error('QA Mailpit search schema');result.push(...page.messages.filter(m=>matches(m,email,purpose)));if(page.messages.length<100)return result;}throw new Error('QA mailbox pagination limit');
}
export async function mailboxSnapshot(email,purpose){return new Set((await matching(email,purpose)).map(m=>m.ID));}
export async function getMessage(id){if(typeof id!=='string'||!id||id.length>200)throw new Error('QA invalid message ID');return api('message/'+encodeURIComponent(id));}
export async function waitForMail(email,purpose,before=new Set(),timeout=30000){return poll(async()=>{const found=(await matching(email,purpose)).filter(m=>!before.has(m.ID));if(found.length>1)throw new Error('QA unexpected duplicate mail');if(!found.length)return null;const m=await getMessage(found[0].ID);if(!matches(m,email,purpose))throw new Error('QA message mismatch');return m;},{timeout,label:'new Mailpit message'});}
export function extractVerificationCode(message){const codes=[...String(message.Text??'').matchAll(/^Код подтверждения:[ \t]*(\d{6})[ \t]*\r?$/gm)];if(codes.length!==1)throw new Error('QA invalid verification message');return codes[0][1];}
export function extractAuthLink(message,purpose,id){
  const links=String(message.Text??'').match(/https?:\/\/[^\s<>]+/g)??[];if(links.length!==1||!routes[purpose]||!uuid.test(id))throw new Error('QA invalid link message');
  let u;try{u=new URL(links[0]);}catch{throw new Error('QA malformed auth link');}
  const p=new URLSearchParams(u.hash.slice(1));if(u.origin!==BASE_URL||u.pathname!==routes[purpose]||u.search||u.username||u.password||[...p.keys()].sort().join(',')!=='id,token'||p.get('id')!==id||!/^[-\w]{43}$/.test(p.get('token')??''))throw new Error('QA unexpected auth link');
  return {url:u.href,id,secret:p.get('token')};
}
// A bounded negative observation complements a terminal outbox-state assertion.
export async function expectNoNewMail(email,purpose,before,{window=2000,interval=250}={}){
 const deadline=Date.now()+window;const {setTimeout:delay}=await import('node:timers/promises');
 do{if((await matching(email,purpose)).some(m=>!before.has(m.ID)))throw new Error('QA unexpected new message');const remaining=deadline-Date.now();if(remaining<=0)return;await delay(Math.min(interval,remaining));}while(true);
}

// Exact recipient + order/request number + event text. Search is bounded and non-destructive.
export async function tradeMessages(email,number,text){
 if(!emailPattern.test(email)||typeof number!=='string'||!number||typeof text!=='string'||!text)throw new Error('QA invalid trade mailbox filter');
 const result=[];for(let start=0;start<10000;start+=100){const q=new URLSearchParams({query:'to:'+email,start:String(start),limit:'100'});const page=await api('search?'+q);if(!Array.isArray(page.messages))throw new Error('QA Mailpit search schema');for(const m of page.messages.filter(m=>m.Subject==='Ювелирный Маркет — '+number&&m.To?.length===1&&m.To[0].Address?.toLowerCase()===email)){const full=await getMessage(m.ID);if(String(full.Text??'').includes(text)&&String(full.Text??'').includes(number))result.push(full);}if(page.messages.length<100)return result;}throw new Error('QA mailbox pagination limit');
}

export function extractOrderClaim(message,number){
 const prefix='Заказ '+number+'. Код подтверждения (15 минут): ';
 const text=String(message.Text??'').trim();
 if(!text.startsWith(prefix)||!/^[-\w]{43}$/.test(text.slice(prefix.length)))throw new Error('QA invalid claim mail');
 return text.slice(prefix.length);
}
