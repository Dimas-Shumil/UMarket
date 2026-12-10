// Disabled by default; enable only after mailbox/notification acceptance.
export const orderMailKinds=['ORDER_CREATED','ORDER_CONFIRMED','ORDER_READY_FOR_PICKUP','ORDER_CANCELLED'];
export async function queueOrderMail(tx,order,kind,security){
 if(process.env.ORDER_EMAIL_ENABLED!=='1'||!orderMailKinds.includes(kind)||!security)return;
 const address=kind==='ORDER_CREATED'?process.env.TO_EMAIL?.trim():order.email;
 if(!address)return;
 const texts={ORDER_CREATED:'Поступил новый заказ. Проверьте его в административной панели.',ORDER_CONFIRMED:'Наличие изделий подтверждено. Дальнейшие условия уточняются в заказе.',ORDER_READY_FOR_PICKUP:'Заказ готов к получению в выбранном филиале. Откройте заказ для просмотра кода получения.',ORDER_CANCELLED:'Заказ отменён.'};
 await tx.outboxMessage.create({data:{kind,operationId:order.id,dedupKey:`${kind}:${order.id}`,payload:security.seal({address,subject:`Ювелирный Маркет — ${order.number}`,text:`Заказ ${order.number}. ${texts[kind]}`})}});
}

export const logisticsMailEvents={
 ORDER_LOGISTICS_PLANNED:{staff:true,text:'Сформирован логистический план. Проверьте операции в административной панели.'},
 ORDER_TRANSFER_STARTED:{staff:false,text:'Начато перемещение украшений между филиалами. Следите за состоянием заказа.'},
 ORDER_ASSEMBLED:{staff:false,text:'Все украшения поступили в выбранный филиал. Дождитесь сообщения о готовности к выдаче или оплате.'},
 ORDER_ASSEMBLED_STAFF:{staff:true,text:'Сборка заказа завершена. Проверьте готовность к выдаче или дальнейшему оформлению.'},
 ORDER_DELIVERY_QUOTE:{staff:false,text:'Подготовлены условия доставки. Откройте заказ, чтобы проверить стоимость и сроки.'},
 ORDER_DELIVERY_DECIDED:{staff:true,text:'Покупатель ответил на предложение доставки. Проверьте актуальные условия заказа.'},
 ORDER_LOGISTICS_ISSUE:{staff:true,text:'Зафиксирована логистическая проблема. Проверьте заказ в административной панели.'},
 ORDER_CANCELLATION_REQUESTED:{staff:true,text:'Покупатель запросил отмену заказа с открытыми перемещениями. Закройте неотправленные перемещения и контролируйте приёмку изделий в пути.'}
};
export async function queueLogisticsMail(tx,order,kind,eventId,security,context={}){
 const event=logisticsMailEvents[kind];if(process.env.ORDER_EMAIL_ENABLED!=='1'||!event||!security)return;
 const address=event.staff?process.env.TO_EMAIL?.trim():order.email;if(!address)return;
 const dedupKey=`${kind}:${order.id}:${eventId}`;
 await tx.outboxMessage.upsert({where:{dedupKey},create:{kind,operationId:order.id,dedupKey,payload:security.seal({address,subject:`Ювелирный Маркет — ${order.number}`,text:`Заказ ${order.number}. ${event.text}`,logisticsContext:context})},update:{}});
}
// Do not send outdated quotes or obsolete progress notices. No personal data in event metadata.
export async function logisticsMailCurrent(db,order,kind,context={},time=new Date()){
 if(!order||['CANCELLED','COMPLETED'].includes(order.status))return false;
 const plan=await db.orderLogistics.findUnique({where:{orderId:order.id},include:{transfers:true,quotes:{orderBy:{version:'desc'},take:1,include:{consent:true}}}});
 if(!plan)return false;
 if(kind==='ORDER_CANCELLATION_REQUESTED')return !!plan.cancellationRequestedAt;
 if(plan.cancellationRequestedAt)return false;
 if(kind==='ORDER_LOGISTICS_PLANNED')return plan.version===context.planVersion;
 if(kind==='ORDER_TRANSFER_STARTED')return plan.transfers.some(t=>t.id===context.transferId&&['IN_TRANSIT','RETURNING'].includes(t.status));
 if(['ORDER_ASSEMBLED','ORDER_ASSEMBLED_STAFF'].includes(kind))return plan.version===context.planVersion&&!plan.transfers.some(t=>['REQUESTED','READY','IN_TRANSIT','RETURNING'].includes(t.status))&&order.status==='CONFIRMED'&&+order.reserveUntil>+time;
 if(kind==='ORDER_LOGISTICS_ISSUE')return plan.transfers.some(t=>t.id===context.transferId&&!!t.issue)||!!await db.orderIssue.findFirst({where:{orderId:order.id,resolvedAt:null}});
 if(['ORDER_DELIVERY_QUOTE','ORDER_DELIVERY_DECIDED'].includes(kind)){
  const q=plan.quotes[0];if(!q||q.id!==context.quoteId||q.planVersion!==plan.version||+q.expiresAt<=+time||+order.reserveUntil<=+time)return false;
  // Price and address revisions invalidate the quote even without changing the plan.
  const latestPrice=await db.orderPriceAdjustment.findFirst({where:{orderItem:{orderId:order.id}},orderBy:{orderVersion:'desc'},select:{orderVersion:true}});
  const latestAddress=await db.orderAddressRevision.findFirst({where:{orderId:order.id},orderBy:{version:'desc'},select:{version:true}});
  if(q.priceVersion!==(latestPrice?.orderVersion??0)||q.addressVersion!==(latestAddress?.version??0))return false;
  return kind==='ORDER_DELIVERY_QUOTE'?!q.consent:!!q.consent;
 }
 return false;
}
