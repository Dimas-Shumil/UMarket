// Disabled by default; enable only after mailbox/notification acceptance.
export const orderMailKinds=['ORDER_CREATED','ORDER_CONFIRMED','ORDER_READY_FOR_PICKUP','ORDER_CANCELLED'];
export async function queueOrderMail(tx,order,kind,security){
 if(process.env.ORDER_EMAIL_ENABLED!=='1'||!orderMailKinds.includes(kind)||!security)return;
 const address=kind==='ORDER_CREATED'?process.env.TO_EMAIL?.trim():order.email;
 if(!address)return;
 const texts={ORDER_CREATED:'Поступил новый заказ. Проверьте его в административной панели.',ORDER_CONFIRMED:'Наличие изделий подтверждено. Дальнейшие условия уточняются в заказе.',ORDER_READY_FOR_PICKUP:'Заказ готов к получению в выбранном филиале. Откройте заказ для просмотра кода получения.',ORDER_CANCELLED:'Заказ отменён.'};
 await tx.outboxMessage.create({data:{kind,operationId:order.id,dedupKey:`${kind}:${order.id}`,payload:security.seal({address,subject:`Ювелирный Маркет — ${order.number}`,text:`Заказ ${order.number}. ${texts[kind]}`})}});
}
