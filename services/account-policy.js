import {randomInt} from 'node:crypto';
export const orderOwnerWhere=customerId=>({OR:[{customerId},{accountLink:{is:{customerId}}}]});
export const liveOrders={status:{notIn:['COMPLETED','CANCELLED']}};
export const collectionScope=customerId=>({OR:[
 {reservation:{is:{orderItem:{is:{order:{is:{AND:[orderOwnerWhere(customerId),{status:'COMPLETED',paymentMethod:{in:['CASH','CARD_PICKUP']}}]}}}}}}},
 {reservation:{is:{fittingRequest:{is:{customerId,status:'COMPLETED',outcome:'PURCHASED'}}}}},
 {accountLink:{is:{customerId}},OR:[{reservationId:null},{reservation:{is:{origin:'EMPLOYEE'}}}]},
 {paymentMethod:'PREPAID',fulfillmentItem:{isNot:null},reservation:{is:{orderItem:{is:{order:{is:orderOwnerWhere(customerId)}}}}}}
]});
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const makeSaleCode=()=>Array.from({length:20},()=>alphabet[randomInt(alphabet.length)]).join('');
export const normalizeSaleCode=code=>code.replace(/[\s-]/g,'').toUpperCase();
