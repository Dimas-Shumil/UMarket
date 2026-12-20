import {registerPage} from './admin-navigation.js';
export async function mountPage(scope){
 const {document,request}=scope,$=id=>document.getElementById(id);
 const root=$('finance-content'),detail=$('finance-detail'),notice=$('finance-status');
 const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=String(text);if(cls)n.className=cls;return n;};
 const money=(v,c)=>{const n=BigInt(v),a=n<0n?-n:n;return (n<0n?'−':'')+(a/100n).toLocaleString('ru-RU')+','+String(a%100n).padStart(2,'0')+' '+c;};
 const btn=(title,fn)=>{const b=el('button',title,'subtle');b.type='button';b.addEventListener('click',()=>void run(fn));return b;};
 let busy=false,tab='summary',page=1,qa=false,me;
 const run=async fn=>{if(busy)return;busy=true;notice.textContent='Загрузка…';try{await fn();notice.textContent='';}catch(e){if(e.status===401)scope.goLogin();else notice.textContent=e.message||'Ошибка запроса.';}finally{busy=false;}};
 scope.guard=()=>({busy});
 if(!(await scope.context()).authenticated)return scope.goLogin();
 me=await request('/me');$('identity').textContent=me.email+' · '+me.role;$('logout').disabled=false;$('logout').addEventListener('click',()=>void run(async()=>{await request('/auth/logout','POST');scope.goLogin();}));
 const tabs=el('div',null,'catalog-actions'),form=el('form'),fields=el('div',null,'catalog-fields'),out=el('div');
 const select=(name,label,opts)=>{const l=el('label',label),n=el('select');n.name=name;for(const [v,t] of opts){const o=el('option',t);o.value=v;n.append(o);}l.append(n);fields.append(l);};
 select('mode','Контур',[['TEST','Тестовый'],['LIVE','Реальный'],['UNKNOWN','Не определён']]);
 const branches=(await request('/branches')).branches;
 select('branchId','Филиал',[['','Все доступные'],...branches.map(b=>[b.id,b.name])]);
 select('provider','Провайдер',[['','Все'],['FAKE','Fake'],['YOOKASSA','ЮKassa']]);
 select('kind','Тип',[['','Все'],['PAYMENT','Оплата'],['REFUND','Возврат']]);
 select('status','Состояние',[['','Все'],...['CREATED','SUBMITTING','PENDING','UNKNOWN','SUCCEEDED','CANCELLED'].map(s=>[s,s])]);
 for(const [name,title] of [['from','С'],['to','До (не включая)']]){const l=el('label',title),n=el('input');n.name=name;n.type='datetime-local';l.append(n);fields.append(l);}
 const submit=el('button','Применить');submit.type='submit';form.append(fields,submit);form.addEventListener('submit',e=>{e.preventDefault();page=1;void run(refresh);});
 const tabsList=[['summary','Сводка'],['operations','Операции'],...(me.role==='OWNER'?[['problems','Проблемы'],['history','История']]:[])];
 for(const [key,title] of tabsList)tabs.append(btn(title,async()=>{tab=key;page=1;detail.hidden=true;await refresh();}));
 tabs.append(btn('Обновить',refresh));
 root.append(tabs,form,out);root.hidden=false;
 const row=(title,lines)=>{const d=el('section',null,'catalog-item');d.append(el('strong',title),...lines.map(v=>el('p',v)));return d;};
 const paging=(more)=>{const d=el('div',null,'catalog-actions'),prev=btn('Назад',async()=>{page--;await refresh();}),next=btn('Далее',async()=>{page++;await refresh();});prev.disabled=page===1;next.disabled=!more;d.append(prev,el('span','Страница '+page),next);out.append(d);};
 async function inspect(id){
  const r=await request('/finances/payments/'+id);detail.hidden=false;detail.replaceChildren(row('Локальная диагностика '+id,[r.observedAt,'Версия '+r.version, r.status+' · '+money(r.amountKopecks,r.currency),...r.refunds.map(x=>'Возврат '+x.status+' · '+money(x.amountKopecks,r.currency)),...r.fiscalOperations.map(x=>'Фискализация '+x.status),'Свежий запрос провайдеру не выполнялся.',...r.foundCodes.length?r.foundCodes:['Локальные расхождения не обнаружены.']]));
  if(qa){const operationId=crypto.randomUUID();detail.append(btn('Зафиксировать проверку',async()=>{await request('/finances/reconcile','POST',{paymentId:id,operationId});await inspect(id);}));}
 }
 async function refresh(){
  form.hidden=!['summary','operations'].includes(tab);out.replaceChildren();
  if(tab==='summary'||tab==='operations'){
   const q=new URLSearchParams({page:String(page)});for(const [k,v] of new FormData(form))if(v)q.set(k,['from','to'].includes(k)?new Date(v).toISOString():v);
   const data=await request('/finances?'+q);qa=data.qa;
   if(tab==='summary'){out.append(el('p',(data.scope==='ALL'?'Суммы по всем филиалам.':'Только доступные позиции; общая доставка исключена.')+' Тип и состояние фильтруют список операций, не сводку.'));for(const t of data.totals){const d=el('div',null,'catalog-fields');for(const [key,label] of [['paid','Подтверждённые оплаты'],['returned','Подтверждённые возвраты'],['net','Оплаты за вычетом возвратов'],['reserved','Резерв возвратов'],['unconfirmed','Неподтверждённые оплаты'],['unconfirmedRefund','Неподтверждённые результаты возвратов'],['items','Оплаченные изделия'],['delivery','Оплаченная доставка'],['fulfilled','Исполненные позиции']])d.append(row(label,[money(t[key],t.currency)]));out.append(d);}if(!data.totals.length)out.append(el('p','За выбранный период операций нет.'));return;}
   for(const r of data.rows){const d=row(r.kind==='PAYMENT'?'Оплата':'Возврат',[money(r.amountKopecks,r.currency),r.status+' · '+r.provider,new Date(r.time).toLocaleString('ru-RU'),r.id]);if(me.role==='OWNER')d.append(btn('Диагностика',()=>inspect(r.paymentId)));out.append(d);}paging(data.hasMore);return;
  }
  if(tab==='problems'){
   const rows=await request('/finances/problems?page='+page);const jobs=await request('/finances/monitor?page='+page);
   out.append(el('h2','Зафиксированные расхождения'));for(const r of rows){const d=row(r.code,[r.status,r.paymentId]);d.append(btn('Диагностика',()=>inspect(r.paymentId)));const comment=el('textarea');comment.maxLength=300;comment.placeholder='Служебный комментарий (без персональных данных)';if(qa)d.append(comment);if(qa)for(const [status,label] of [['ACKNOWLEDGED','Ознакомился'],['REVIEW_REQUIRED','Ручная проверка']]){const operationId=crypto.randomUUID();d.append(btn(label,async()=>{await request('/finances/problems/'+r.id+'/review','POST',{operationId,status,version:r.version,...(comment.value.trim()?{comment:comment.value.trim()}:{})});await refresh();}));}out.append(d);}
   out.append(el('h2','Очереди'));for(const j of jobs)out.append(row(j.kind+' · '+j.status,[j.id,j.overdue?'Просрочено':'Ожидает обработки',j.expiredLease?'Блокировка истекла':'']));paging(rows.length===30||jobs.length===30);return;
  }
  const a=await request('/finances/history?page='+page);out.append(el('h2','Запуски'));for(const r of a.runs)out.append(row(r.paymentId,[new Date(r.createdAt).toLocaleString('ru-RU'),'Сотрудник '+r.employeeId,r.event?.observationKind??'Нет результата',...r.event?.foundCodes??[]]));out.append(el('h2','Действия'));for(const e of a.events)out.append(row(e.discrepancy.code,[e.status,new Date(e.createdAt).toLocaleString('ru-RU'),e.employeeId,e.comment??'']));paging(a.runs.length===30||a.events.length===30);
 }
 await run(refresh);
}
registerPage(import.meta.url, mountPage);
