export const MAX_ITEMS=20, MAX_PENDING=3, QUOTE_MS=10*60_000, GUEST_MS=30*86400_000, MAX_HOLD_MS=72*3600_000;
// Count real elapsed working minutes in each branch's IANA timezone, including DST.
// BranchHours uses ISO weekdays (1=Monday) and same-day intervals.
export function confirmationDeadline(start, branches, minutes, maxHours=72) {
  const startMs=+start, end=startMs+maxHours*3600_000;
  if(!Number.isInteger(maxHours)||maxHours<1||maxHours>72||!branches.length||!Number.isInteger(minutes)||minutes<1||minutes>720) return null;
  let latest=startMs;
  for(const branch of branches){
    if(!branch.hours?.length) return null;
    let formatter;try{formatter=new Intl.DateTimeFormat('en-GB',{timeZone:branch.timezone,weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});}catch{return null;}
    const days=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
    const clock=d=>d.getUTCHours()*60+d.getUTCMinutes();
    const intervals=branch.hours.map(h=>[h.weekday,clock(h.opensAt),clock(h.closesAt)]);
    let remaining=minutes*60_000, t=startMs;
    while(t<end&&remaining>0){
      const p=Object.fromEntries(formatter.formatToParts(new Date(t)).map(x=>[x.type,x.value]));
      const weekday=days.indexOf(p.weekday)+1, m=Number(p.hour)*60+Number(p.minute);
      const step=Math.min(end-t,60_000-(t%60_000));
      if(intervals.some(([d,a,b])=>d===weekday&&m>=a&&m<b)){if(remaining<=step){t+=remaining;remaining=0;break;}remaining-=step;}
      t+=step;
    }
    if(remaining>0)return null; // no sufficient opening time inside cap: fail closed
    latest=Math.max(latest,t);
  }
  return new Date(latest);
}
export const orderPurpose=method=>['CASH','CARD_PICKUP'].includes(method)?'PICKUP':'PURCHASE';
export const jsonSafe=value=>JSON.parse(JSON.stringify(value,(_k,v)=>typeof v==='bigint'?v.toString():v));
export const ownerKey=(security,owner)=>security.digest('order-owner-v1',owner.customerId?'customer:'+owner.customerId:'guest:'+owner.guestSessionId);
export function signQuote(security,claims){const body=Buffer.from(JSON.stringify(claims)).toString('base64url');return body+'.'+security.digest('order-quote-v1',body);}
export function readQuote(security,token,equal){
  if(typeof token!=='string'||token.length>16000||!/^[-\w]+\.[a-f0-9]{64}$/.test(token))return null;
  const [body,signature]=token.split('.');if(!equal(signature,security.digest('order-quote-v1',body)))return null;
  try{return JSON.parse(Buffer.from(body,'base64url').toString('utf8'));}catch{return null;}
}
