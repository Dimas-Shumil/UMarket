// Read-only metrics use the existing employee-scoped API. Missing values never become zero.
const numberFormat=new Intl.NumberFormat('ru-RU');
export function formatKopecks(value){const n=BigInt(value);const sign=n<0n?'−':'';const a=n<0n?-n:n;return `${sign}${numberFormat.format(a/100n)}${a%100n?','+String(a%100n).padStart(2,'0'):''} ₽`;}
export function localDays(now=new Date()){
  const end=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1);
  return Array.from({length:7},(_,i)=>{const from=new Date(end.getFullYear(),end.getMonth(),end.getDate()-7+i);const to=new Date(from.getFullYear(),from.getMonth(),from.getDate()+1);return {from,to,label:from.toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'})};});
}
function show(document,key,value){for(const node of document.querySelectorAll(`[data-overview="${key}"]`))node.textContent=value;}
function count(value){if(!Number.isSafeInteger(value)||value<0)throw new Error('Invalid count');return numberFormat.format(value);}
function chart(document,root,days,values){
  const ns='http://www.w3.org/2000/svg';const make=(tag,attrs={},text)=>{const n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));if(text!==undefined)n.textContent=text;return n;};
  const max=values.reduce((a,b)=>a>b?a:b,0n);const svg=make('svg',{viewBox:'0 0 490 170',class:'overview-chart',role:'img','aria-label':'Офлайн-продажи за семь дней: '+days.map((d,i)=>`${d.label} — ${formatKopecks(values[i])}`).join('; ')});
  for(const y of [20,60,100,140])svg.append(make('line',{x1:12,x2:478,y1:y,y2:y}));
  values.forEach((v,i)=>{const x=28+i*67,h=max>0n?Number(v*120n/max):0;if(h>0){const bar=make('rect',{x,y:140-h,width:32,height:h,rx:4});bar.append(make('title',{},days[i].label+' · '+formatKopecks(v)));svg.append(bar);}else svg.append(make('line',{x1:x,x2:x+32,y1:139,y2:139}));svg.append(make('text',{x:x+16,y:158,'text-anchor':'middle'},days[i].label));});
  if(max===0n)svg.append(make('text',{x:245,y:79,'text-anchor':'middle'},'Продаж за период нет'));
  root.classList.remove('overview-chart-empty');root.replaceChildren(svg);
}
export async function loadOverview(request,document=globalThis.document){
  const root=document.querySelector('[data-sales-chart]');if(!root)return;
  const jobs=[
    request('/orders/summary').then(data=>{show(document,'pending',count(data.pending));show(document,'urgent',count(data.urgent));const link=document.querySelector('.sidebar a[href="/admin/orders"] .shell-link-label');if(link)link.textContent='Заказы'+(data.pending?` (${data.pending})`:'');}),
    request('/reservations?status=ACTIVE&limit=1').then(data=>show(document,'reservations',count(data.total))),
    request('/fittings?status=PENDING_CONFIRMATION&limit=1').then(data=>show(document,'fittings',count(data.total))),
    request('/transfers?status=IN_TRANSIT&limit=1').then(data=>show(document,'transfers',count(data.total))),
  ];
  const days=localDays();
  jobs.push(Promise.all(days.map(async ({from,to})=>{const q=new URLSearchParams({from:from.toISOString(),to:to.toISOString(),limit:'1'});const d=await request('/sales?'+q);if(!d.totals||!('priceKopecks' in d.totals))throw new Error('Missing total');const n=BigInt(d.totals.priceKopecks??0);if(n<0n)throw new Error('Invalid total');return n;})).then(values=>{show(document,'sales',formatKopecks(values.reduce((a,b)=>a+b,0n)));chart(document,root,days,values);}).catch(()=>{root.textContent='Не удалось загрузить динамику продаж.';}));
  await Promise.allSettled(jobs);
}
