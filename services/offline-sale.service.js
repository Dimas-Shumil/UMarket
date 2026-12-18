import { demoStock } from './commerce.service.js';
import { freezeSaleHistory,saleHistory } from './account-history.service.js';
import { transferSelection } from './transfer-policy.js';
import { inventoryTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
import { scopedItem, operation, now, denied, dto, verifyReservationCode } from './reservation.service.js';
import { canReleaseReservation } from './reservation-policy.js';
import { lockedSettings } from './trade-settings.service.js';
import { calculateSale, discountLimit, saleBase } from './sales-policy.js';
export const json = value => JSON.parse(JSON.stringify(value, (_k,v)=>typeof v==='bigint'?v.toString():v));
export async function sellInTransaction(tx, actor, input, requestId, security, fittingId=null) {
  await scopedItem(tx, actor, input.itemId, true);
  const { confirmationCode, operationId, ...normalized } = input;
  const fingerprint = {action:'SALE', ...normalized, ...(confirmationCode && {proof:security.digest('sale-proof-v1',confirmationCode)})};
  return operation(tx, actor, operationId, fingerprint, async()=>{
    const item=await tx.item.findUniqueOrThrow({where:{id:input.itemId},include:{branch:true,product:true,stones:true,transfers:transferSelection,reservations:{where:{status:'ACTIVE'}}}});
    if(demoStock(item)||item.transfers.length||item.status!=='AT_BRANCH'||!item.branch?.active||item.product.status==='ARCHIVED'||item.priceKopecks===null||item.priceKopecks<=0n||item.currency!=='RUB') return denied('Экземпляр недоступен для продажи.');
    const reservation=item.reservations[0];
    if(reservation?.origin==='FITTING'&&(!fittingId||!await tx.fittingRequest.findFirst({where:{id:fittingId,reservationId:reservation.id,status:'IN_PROGRESS'}})))return denied('Резерв управляется примеркой.');
    if(reservation?.origin==='ORDER')return denied('Резерв управляется заказом.');
    const settings=await lockedSettings(tx,'sales');
    const time=await now(tx);
    if((reservation?.id??null)!==(input.reservationId??null)) return denied('Активный резерв не соответствует операции.');
    if(reservation && (reservation.branchId!==item.branchId||reservation.expiresAt<=time||!canReleaseReservation(reservation.paymentState)||!reservation.reservedPriceKopecks||!reservation.codeDigest)) return denied('Продажа по резерву недоступна.');
    const base=saleBase(item.priceKopecks,reservation?.reservedPriceKopecks??null);
    if(item.version!==input.version||settings.version!==input.settingsVersion||base.toString()!==input.expectedBaseKopecks||item.priceKopecks.toString()!==input.expectedCatalogKopecks) return denied('Цена, экземпляр или политика скидок изменились. Проверьте данные повторно.');
    const limit=discountLimit(actor.role,settings), calculated=calculateSale(base,input.discountMode,input.discountValue,limit,input.discountReason);
    if(!calculated||calculated.total.toString()!==input.expectedTotalKopecks) return denied('Недопустимая скидка или итоговая стоимость.');
    if(reservation && !await verifyReservationCode(tx,reservation,confirmationCode,security,time)) return denied('Код не подтверждён или временно заблокирован.');
    return commitLockedSale(tx,actor,{item,reservation,operationId,base,calculated,limit,settings,input,time,requestId});
  });
}
export const createSale=(db,session,input,requestId,security)=>inventoryTransaction(db,session,(tx,actor)=>sellInTransaction(tx,actor,input,requestId,security));

// Shared write primitive: callers must hold stock locks and validate all business rules.
export async function commitLockedSale(tx,actor,{item,reservation,operationId,base,calculated,limit,settings,input,time,requestId,snapshot,historySnapshot}) {
    if(reservation) await tx.reservation.update({where:{id:reservation.id},data:{status:'COMPLETED',releasedAt:time}});
    const history=historySnapshot??await saleHistory(tx,item.id);
    const sale=await tx.offlineSale.create({data:{itemId:item.id,branchId:item.branchId,employeeId:actor.id,reservationId:reservation?.id??null,operationId,
      catalogPriceKopecks:item.priceKopecks,originalPriceKopecks:base,discountKopecks:calculated.discount,priceKopecks:calculated.total,
      discountReason:calculated.discount>0n?input.discountReason:null,discountLimitSnapshot:limit,paymentMethod:input.paymentMethod,soldAt:time,
      snapshot:json({...((snapshot??{name:item.product.name,sku:item.sku,uin:item.uin,condition:item.condition,metal:item.metal,fineness:item.fineness,weightGrams:item.weightGrams,sizeValue:item.sizeValue,sizeUnit:item.sizeUnit,color:item.color,conditionDescription:item.conditionDescription,defects:item.defects,completeness:item.completeness,stones:item.stones,role:actor.role,settingsVersion:settings.version,reservedPriceKopecks:reservation?.reservedPriceKopecks??null,branchName:item.branch.name,employeeName:[actor.firstName,actor.lastName].filter(Boolean).join(' ')})),...history})}});
    await freezeSaleHistory(tx,sale,history);
    await tx.item.update({where:{id:item.id},data:{status:'SOLD',version:{increment:1}}});
    if(reservation) await tx.auditEvent.create({data:{objectType:'Item',objectId:item.id,branchId:item.branchId,actorId:actor.id,requestId,action:'RESERVATION_COMPLETED',changes:{reservation:dto({...reservation,status:'COMPLETED',releasedAt:time}),saleId:sale.id}}});
    await tx.auditEvent.create({data:{objectType:'Item',objectId:item.id,branchId:item.branchId,actorId:actor.id,requestId,action:'OFFLINE_SALE_CREATED',changes:{sale:json(sale)}}});
    return {status:201,result:json(sale)};
}
