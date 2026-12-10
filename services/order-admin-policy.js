export const terminalOrder = status => ['CANCELLED','COMPLETED'].includes(status);
export const offlinePickup = row => row.fulfillmentMethod==='PICKUP' && ['CASH','CARD_PICKUP'].includes(row.paymentMethod) && row.items.every(l=>(l.item?.branchId??l.sourceBranchId)===row.pickupBranchId);
export const canBranch = (actor,ids,branchId) => actor.role==='OWNER' || ids.has(branchId);
export const coordinates = (actor,ids,row) => actor.role==='OWNER'||(row.fulfillmentMethod==='PICKUP'&&ids.has(row.pickupBranchId))||!!(row.logistics&&ids.has(row.logistics.coordinatorBranchId));
export const canManage = (actor,ids,row) => coordinates(actor,ids,row)&&actor.role!=='STAFF';
export const currentPrice = line => line.adjustments?.[0]?.newPriceKopecks??line.unitPriceKopecks;
export const orderDeadline = row => row.reserveUntil??row.confirmationDueAt;
export const orderHoldHours = (row,settings) => offlinePickup(row)?settings.pickupHours:settings.deferredOrderHours;
