import { setTimeout as delay } from 'node:timers/promises';
export async function poll(read,{timeout=30000,interval=500,label='condition'}={}) {
  const end=Date.now()+timeout;
  do { const value=await read(); if(value)return value; const remaining=end-Date.now(); if(remaining<=0)break; await delay(Math.min(interval,remaining)); } while(Date.now()<end);
  throw new Error(`QA timeout: ${label}`);
}
